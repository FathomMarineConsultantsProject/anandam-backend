import { acceptInvitationsOnSignup } from "./invitation.controller";
import {
  Request,
  Response,
} from "express";

import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

import {
  randomInt,
  randomBytes,
  createHash,
} from "crypto";

import {
  PrismaClient,
  UserRole,
} from "@prisma/client";

import {
  sendPasswordResetEmail,
  sendLoginCodeEmail,
  sendSignupCodeEmail,
  sendAccountExistsEmail,
  mailAvailable,
} from "../utils/mailer";

import {
  emailProblem,
  maskEmail,
  normalizeEmail,
  passwordProblem,
} from "../utils/validation";

import {
  OTP_MAX_RESENDS,
  OTP_MINUTES,
  OTP_RESEND_SECONDS,
  checkCode,
  clientAddress,
  createChallenge,
  findOpenChallenge,
  fingerprint,
  loginOtpEnabled,
  replaceCode,
  throttleBlocked,
  throttleClear,
  throttleRecord,
} from "../services/authSecurity";


const prisma = new PrismaClient();


// ======================================================
// AUTH SESSION CONFIGURATION
// ======================================================

// Access token = 6 hours
const ACCESS_TOKEN_EXPIRES_IN =
  "6h" as const;

const ACCESS_TOKEN_EXPIRES_SECONDS =
  6 * 60 * 60;


// Refresh/login session = 7 days
const REFRESH_TOKEN_EXPIRES_IN =
  "7d" as const;

const REFRESH_TOKEN_EXPIRES_MS =
  7 * 24 * 60 * 60 * 1000;

const REFRESH_TOKEN_EXPIRES_SECONDS =
  7 * 24 * 60 * 60;


// ======================================================
// TOKEN HELPERS
// ======================================================

const generateRefreshToken = (
  userId: string
) => {
  /*
    tokenId makes refresh tokens unique even if
    the same user logs in twice during the same second.
  */

  const tokenId =
    randomBytes(16).toString("hex");


  return jwt.sign(
    {
      userId,
      tokenId,
    },

    process.env
      .JWT_REFRESH_SECRET as string,

    {
      expiresIn:
        REFRESH_TOKEN_EXPIRES_IN,
    }
  );
};


const generateAccessToken = (
  userId: string,
  sessionId: string
) => {
  return jwt.sign(
    {
      userId,
      sessionId,
    },

    process.env
      .JWT_ACCESS_SECRET as string,

    {
      expiresIn:
        ACCESS_TOKEN_EXPIRES_IN,
    }
  );
};


// ======================================================
// CREATE LOGIN SESSION
// ======================================================

const createAuthSession = async (
  userId: string
) => {
  const refreshToken =
    generateRefreshToken(userId);


  const expiresAt =
    new Date(
      Date.now() +
        REFRESH_TOKEN_EXPIRES_MS
    );


  /*
    One RefreshToken DB row represents
    one login/device session.
  */

  const session =
    await prisma.refreshToken.create({
      data: {
        token:
          refreshToken,

        userId,

        expiresAt,
      },
    });


  const accessToken =
    generateAccessToken(
      userId,
      session.id
    );


  return {
    accessToken,
    refreshToken,
    sessionExpiresAt:
      session.expiresAt,
  };
};


// ======================================================
// REGISTER USER
//
// Existing USER registration remains the default.
// Send accountType: "PRACTITIONER" to create a practitioner account.
//
// SUPER_ADMIN can NEVER self-register through this endpoint.
// ======================================================

const makePractitionerSlug = (
  fullName: string
) => {
  const base =
    fullName
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") ||
    "practitioner";

  const suffix =
    randomBytes(4).toString("hex");

  return `${base}-${suffix}`;
};


const DUMMY_HASH = bcrypt.hashSync("anandum-placeholder-password", 10);

const HOUR_MS = 60 * 60 * 1000;
const QUARTER_HOUR_MS = 15 * 60 * 1000;

const addressOf = (req: Request) => fingerprint(clientAddress(req));

const challengeResponse = (
  purpose: "LOGIN" | "SIGNUP",
  challengeId: string,
  email: string
) => ({
  status: "otp_required",
  purpose,
  challengeId,
  email: maskEmail(email),
  expiresInSeconds: OTP_MINUTES * 60,
  resendAfterSeconds: OTP_RESEND_SECONDS,
});

const tooMany = (res: Response, seconds = 3600) =>
  res.status(429).json({
    error: "Too many attempts. Please try again later.",
    retryAfterSeconds: seconds,
  });


type NewAccount = {
  email: string;
  passwordHash: string;
  fullName: string;
  role: UserRole;
  rank: string | null;
  vessel: string | null;
};


const createAccount = async (
  data: NewAccount
) =>
  prisma.$transaction(
    async (tx) => {
      const user =
        await tx.user.create({
          data: {
            email: data.email,
            passwordHash: data.passwordHash,
            fullName: data.fullName,
            role: data.role,
            rank:
              data.role === UserRole.USER
                ? data.rank
                : null,
            vessel:
              data.role === UserRole.USER
                ? data.vessel
                : null,
          },
        });

      if (data.role === UserRole.PRACTITIONER) {
        await tx.practitionerProfile.create({
          data: {
            userId: user.id,
            slug: makePractitionerSlug(data.fullName),
            approvalStatus: "DRAFT",
            isVisible: false,
            onboardingStep: 1,
            onboardingCompleted: false,
          },
        });
      }

      if (data.role === UserRole.RESORT_OWNER) {
        await tx.resortOwnerProfile.create({
          data: { userId: user.id },
        });
      }

      return user;
    }
  );


export const registerUser = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || "");
    const fullName = String(req.body.fullName || "").trim();

    const rank = req.body.rank ? String(req.body.rank).trim().slice(0, 80) : null;
    const vessel = req.body.vessel ? String(req.body.vessel).trim().slice(0, 120) : null;

    const requestedAccountType = String(
      req.body.accountType || req.body.role || "USER"
    ).trim().toUpperCase();

    if (!email || !password || !fullName) {
      return res.status(400).json({
        error: "Full name, email and password are required",
      });
    }

    if (fullName.length > 120) {
      return res.status(400).json({ error: "Name is too long.", field: "fullName" });
    }

    const emailError = emailProblem(email);
    if (emailError) {
      return res.status(400).json({ error: emailError, field: "email" });
    }

    const passwordError = passwordProblem(password);
    if (passwordError) {
      return res.status(400).json({ error: passwordError, field: "password" });
    }

    if (
      requestedAccountType !== UserRole.USER &&
      requestedAccountType !== UserRole.PRACTITIONER &&
      requestedAccountType !== UserRole.RESORT_OWNER
    ) {
      return res.status(400).json({ error: "Invalid account type" });
    }

    if (loginOtpEnabled() && !mailAvailable()) {
      return res.status(503).json({
        error: "Email verification is temporarily unavailable. Please try again later.",
      });
    }

    const [perEmail, perAddress] = await Promise.all([
      throttleRecord(`signup:email:${fingerprint(email)}`, HOUR_MS),
      throttleRecord(`signup:ip:${addressOf(req)}`, HOUR_MS),
    ]);

    if (perEmail > 5 || perAddress > 20) {
      return tooMany(res);
    }

    const existing = await prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: { id: true },
    });

    const passwordHash = await bcrypt.hash(password, 10);

    if (!loginOtpEnabled()) {
      if (existing) {
        return res.status(409).json({
          error: "An account with this email already exists. Try signing in instead.",
          field: "email",
        });
      }

      const created = await createAccount({
        email,
        passwordHash,
        fullName,
        role: requestedAccountType as UserRole,
        rank,
        vessel,
      });

      await acceptInvitationsOnSignup(created.id, created.email, inviteToken(req.body));
      return signupResponse(res, created);
    }

    const challenge = await createChallenge({
      purpose: "SIGNUP",
      email,
      userId: existing?.id,
      deliverable: !existing,
      payload: existing
        ? null
        : { fullName, passwordHash, role: requestedAccountType, rank, vessel },
    });

    try {
      if (existing) {
        await sendAccountExistsEmail(email);
      } else {
        await sendSignupCodeEmail(email, challenge.code, OTP_MINUTES);
      }
    } catch (mailError) {
      console.error("Signup email failed:", mailError);
    }

    return res.status(200).json(challengeResponse("SIGNUP", challenge.id, email));
  } catch (error) {
    console.error("Registration error:", error);

    return res.status(500).json({
      error: "Internal server error during registration",
    });
  }
};


const inviteToken = (body: any) => String(body?.ref || body?.inviteToken || "").slice(0, 80) || undefined;


const SUSPENDED_RESPONSE = {
  error: "This account has been suspended. Please contact support.",
  code: "ACCOUNT_SUSPENDED",
};


const signupResponse = async (res: Response, newUser: { id: string; email: string; fullName: string; role: UserRole }) => {
  const { accessToken, refreshToken, sessionExpiresAt } =
    await createAuthSession(newUser.id);

  return res.status(201).json({
    status: "success",

    accessToken,
    refreshToken,

    accessTokenExpiresInSeconds: ACCESS_TOKEN_EXPIRES_SECONDS,
    refreshTokenExpiresInSeconds: REFRESH_TOKEN_EXPIRES_SECONDS,

    sessionExpiresAt,

    user: {
      id: newUser.id,
      email: newUser.email,
      fullName: newUser.fullName,
      role: newUser.role,
    },

    practitionerOnboarding:
      newUser.role === UserRole.PRACTITIONER
        ? {
            required: true,
            completed: false,
            approvalStatus: "DRAFT",
            nextStep: 1,
          }
        : null,

    resortOnboarding:
      newUser.role === UserRole.RESORT_OWNER
        ? { required: true, completed: false, nextStep: 1, propertyId: null }
        : null,
  });
};


export const verifyRegistration = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const checked = await checkCode(req.body.challengeId, "SIGNUP", req.body.code);

    if (!checked.ok) {
      return res.status(checked.status).json({
        error: checked.message,
        code: checked.code,
        attemptsRemaining: checked.attemptsRemaining,
      });
    }

    const details = checked.row!.payload ? JSON.parse(checked.row!.payload) : null;

    if (!details) {
      return res.status(400).json({
        error: "That code isn't right. Check it and try again.",
        code: "INVALID_CODE",
      });
    }

    const taken = await prisma.user.findFirst({
      where: { email: { equals: checked.row!.email, mode: "insensitive" } },
      select: { id: true },
    });

    if (taken) {
      return res.status(409).json({
        error: "This email can't be used to create an account. Try signing in instead.",
        code: "EMAIL_UNAVAILABLE",
      });
    }

    const newUser = await createAccount({
      email: checked.row!.email,
      passwordHash: details.passwordHash,
      fullName: details.fullName,
      role: details.role as UserRole,
      rank: details.rank ?? null,
      vessel: details.vessel ?? null,
    });

    await acceptInvitationsOnSignup(newUser.id, newUser.email, inviteToken(req.body));
    return signupResponse(res, newUser);
  } catch (error) {
    console.error("Registration verification error:", error);

    return res.status(500).json({
      error: "Internal server error during registration",
    });
  }
};


// ======================================================
// LOGIN USER
// ======================================================

const loginInclude = {
  practitionerProfile: {
    select: {
      id: true,
      onboardingStep: true,
      onboardingCompleted: true,
      approvalStatus: true,
      isVisible: true,
    },
  },
  resortOwnerProfile: {
    select: {
      properties: {
        orderBy: { createdAt: "asc" as const },
        select: {
          id: true,
          onboardingStep: true,
          onboardingCompleted: true,
          status: true,
        },
      },
    },
  },
};

type LoginUser = NonNullable<
  Awaited<ReturnType<typeof findLoginUser>>
>;

const findLoginUser = (where: { id: string } | { email: { equals: string; mode: "insensitive" } }) =>
  prisma.user.findFirst({ where, include: loginInclude });


const issueLogin = async (user: LoginUser) => {
  const { accessToken, refreshToken, sessionExpiresAt } =
    await createAuthSession(user.id);

  const isPractitioner = user.role === UserRole.PRACTITIONER;

  return {
    status: "success",

    accessToken,
    refreshToken,

    accessTokenExpiresInSeconds: ACCESS_TOKEN_EXPIRES_SECONDS,
    refreshTokenExpiresInSeconds: REFRESH_TOKEN_EXPIRES_SECONDS,

    sessionExpiresAt,

    user: {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
    },

    practitionerOnboarding: isPractitioner
      ? {
          required: !user.practitionerProfile?.onboardingCompleted,
          completed: user.practitionerProfile?.onboardingCompleted ?? false,
          approvalStatus: user.practitionerProfile?.approvalStatus ?? "DRAFT",
          nextStep: user.practitionerProfile?.onboardingStep ?? 1,
          profileId: user.practitionerProfile?.id ?? null,
        }
      : null,

    resortOnboarding:
      user.role === UserRole.RESORT_OWNER
        ? (() => {
            const properties = user.resortOwnerProfile?.properties ?? [];
            const draft = properties.find((p) => !p.onboardingCompleted);
            return {
              required: properties.length === 0 || Boolean(draft),
              completed: properties.some((p) => p.onboardingCompleted),
              nextStep: draft?.onboardingStep ?? (properties.length ? 8 : 1),
              propertyId: draft?.id ?? properties[0]?.id ?? null,
              properties,
            };
          })()
        : null,
  };
};


export const loginUser = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || "");

    if (!email || !password) {
      return res.status(400).json({
        error: "Email and password are required",
      });
    }

    const address = addressOf(req);
    const emailKey = `login:${fingerprint(email)}:${address}`;
    const addressKey = `loginip:${address}`;

    const waitSeconds = Math.max(
      await throttleBlocked(emailKey, 8),
      await throttleBlocked(addressKey, 40)
    );

    if (waitSeconds) {
      return res.status(429).json({
        error: "Too many sign-in attempts. Please wait a few minutes and try again.",
        retryAfterSeconds: waitSeconds,
      });
    }

    const user = await findLoginUser({
      email: { equals: email, mode: "insensitive" },
    });

    const isMatch = await bcrypt.compare(
      password,
      user?.passwordHash ?? DUMMY_HASH
    );

    if (!user || !isMatch) {
      await Promise.all([
        throttleRecord(emailKey, QUARTER_HOUR_MS),
        throttleRecord(addressKey, QUARTER_HOUR_MS),
      ]);

      return res.status(401).json({
        error: "Invalid email or password",
      });
    }

    await throttleClear(emailKey);

    if (user.status === "SUSPENDED") {
      return res.status(403).json(SUSPENDED_RESPONSE);
    }

    if (!loginOtpEnabled()) {
      return res.status(200).json(await issueLogin(user));
    }

    if (!mailAvailable()) {
      return res.status(503).json({
        error: "Sign-in verification is temporarily unavailable. Please try again later.",
      });
    }

    const sent = await throttleRecord(`otp:email:${fingerprint(user.email.toLowerCase())}`, HOUR_MS);

    if (sent > 8) {
      return tooMany(res);
    }

    const challenge = await createChallenge({
      purpose: "LOGIN",
      email: user.email.toLowerCase(),
      userId: user.id,
    });

    try {
      await sendLoginCodeEmail(user.email, challenge.code, OTP_MINUTES);
    } catch (mailError) {
      console.error("Login code email failed:", mailError);

      return res.status(502).json({
        error: "We couldn't send your sign-in code. Please try again.",
      });
    }

    return res.status(200).json(
      challengeResponse("LOGIN", challenge.id, user.email)
    );
  } catch (error) {
    console.error("Login error:", error);

    return res.status(500).json({
      error: "Internal server error during login",
    });
  }
};


export const verifyLogin = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const checked = await checkCode(req.body.challengeId, "LOGIN", req.body.code);

    if (!checked.ok) {
      return res.status(checked.status).json({
        error: checked.message,
        code: checked.code,
        attemptsRemaining: checked.attemptsRemaining,
      });
    }

    const user = checked.row!.userId
      ? await findLoginUser({ id: checked.row!.userId })
      : null;

    if (!user) {
      return res.status(400).json({
        error: "That code isn't right. Check it and try again.",
        code: "INVALID_CODE",
      });
    }

    if (user.status === "SUSPENDED") {
      return res.status(403).json(SUSPENDED_RESPONSE);
    }

    return res.status(200).json(await issueLogin(user));
  } catch (error) {
    console.error("Login verification error:", error);

    return res.status(500).json({
      error: "Internal server error during login",
    });
  }
};


export const resendOtp = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const row = await findOpenChallenge(req.body.challengeId);

    if (!row || row.consumedAt) {
      return res.status(400).json({
        error: "This request has expired. Please start again.",
        code: "CODE_EXPIRED",
      });
    }

    const waitMs = row.resendAvailableAt.getTime() - Date.now();

    if (waitMs > 0) {
      return res.status(429).json({
        error: "Please wait before requesting another code.",
        retryAfterSeconds: Math.ceil(waitMs / 1000),
      });
    }

    if (row.resendCount >= OTP_MAX_RESENDS) {
      return res.status(429).json({
        error: "Too many codes requested. Please start again.",
        code: "TOO_MANY_ATTEMPTS",
      });
    }

    const sent = await throttleRecord(`otp:email:${fingerprint(row.email)}`, HOUR_MS);

    if (sent > 8) {
      return tooMany(res);
    }

    const code = await replaceCode(row.id);

    try {
      if (row.purpose === "LOGIN") {
        await sendLoginCodeEmail(row.email, code, OTP_MINUTES);
      } else if (row.payload) {
        await sendSignupCodeEmail(row.email, code, OTP_MINUTES);
      } else {
        await sendAccountExistsEmail(row.email);
      }
    } catch (mailError) {
      console.error("Code resend failed:", mailError);
    }

    return res.status(200).json(
      challengeResponse(row.purpose as "LOGIN" | "SIGNUP", row.id, row.email)
    );
  } catch (error) {
    console.error("Code resend error:", error);

    return res.status(500).json({ error: "Internal server error" });
  }
};


// ======================================================
// REFRESH ACCESS TOKEN
// ======================================================

export const refreshAccessToken =
  async (
    req: Request,
    res: Response
  ): Promise<any> => {
    try {
      const refreshToken =
        String(
          req.body.refreshToken || ""
        ).trim();


      // ------------------------------------------------
      // Missing token
      // ------------------------------------------------

      if (!refreshToken) {
        return res.status(401).json({
          status: "error",

          code:
            "REFRESH_TOKEN_MISSING",

          message:
            "Your session cannot be refreshed. Please sign in again.",

          action:
            "LOGIN_REQUIRED",

          shouldLogout: true,
        });
      }


      // ------------------------------------------------
      // Find login session
      // ------------------------------------------------

      const storedToken =
        await prisma.refreshToken.findUnique({
          where: {
            token:
              refreshToken,
          },
        });


      if (!storedToken) {
        return res.status(401).json({
          status: "error",

          code:
            "SESSION_EXPIRED",

          message:
            "Your session has expired or you have been logged out. Please sign in again.",

          action:
            "LOGIN_REQUIRED",

          shouldLogout: true,
        });
      }


      // ------------------------------------------------
      // Check DB expiration
      // ------------------------------------------------

      if (
        storedToken.expiresAt.getTime() <=
        Date.now()
      ) {
        await prisma.refreshToken.deleteMany({
          where: {
            id:
              storedToken.id,
          },
        });


        return res.status(401).json({
          status: "error",

          code:
            "SESSION_EXPIRED",

          message:
            "Your login session has expired. Please sign in again.",

          action:
            "LOGIN_REQUIRED",

          shouldLogout: true,
        });
      }


      // ------------------------------------------------
      // Verify JWT refresh token
      // ------------------------------------------------

      let decoded: {
        userId: string;
        tokenId?: string;
      };


      try {
        decoded = jwt.verify(
          refreshToken,

          process.env
            .JWT_REFRESH_SECRET as string
        ) as {
          userId: string;
          tokenId?: string;
        };

      } catch (error) {

        /*
          Remove unusable session.
        */

        await prisma.refreshToken.deleteMany({
          where: {
            token:
              refreshToken,
          },
        });


        return res.status(401).json({
          status: "error",

          code:
            "SESSION_EXPIRED",

          message:
            "Your login session has expired. Please sign in again.",

          action:
            "LOGIN_REQUIRED",

          shouldLogout: true,
        });
      }


      // ------------------------------------------------
      // Verify session belongs to same user
      // ------------------------------------------------

      if (
        !decoded.userId ||
        decoded.userId !==
          storedToken.userId
      ) {
        await prisma.refreshToken.deleteMany({
          where: {
            id:
              storedToken.id,
          },
        });


        return res.status(401).json({
          status: "error",

          code:
            "SESSION_INVALID",

          message:
            "Your login session is no longer valid. Please sign in again.",

          action:
            "LOGIN_REQUIRED",

          shouldLogout: true,
        });
      }


      // ------------------------------------------------
      // Generate another 6-hour access token
      // ------------------------------------------------

      const newAccessToken =
        generateAccessToken(
          storedToken.userId,
          storedToken.id
        );


      return res.status(200).json({
        status: "success",

        message:
          "Session refreshed successfully.",

        accessToken:
          newAccessToken,

        accessTokenExpiresInSeconds:
          ACCESS_TOKEN_EXPIRES_SECONDS,

        sessionExpiresAt:
          storedToken.expiresAt,
      });

    } catch (error) {
      console.error(
        "Refresh error:",
        error
      );


      return res.status(500).json({
        status: "error",

        code:
          "REFRESH_FAILED",

        message:
          "Unable to refresh your session. Please try again.",
      });
    }
  };


// ======================================================
// LOGOUT USER
// ======================================================

export const logoutUser = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const refreshToken =
      String(
        req.body.refreshToken || ""
      ).trim();


    if (!refreshToken) {
      return res.status(400).json({
        status: "error",

        code:
          "REFRESH_TOKEN_REQUIRED",

        message:
          "Unable to identify the current login session.",
      });
    }


    /*
      Remove this particular login/device session.

      Because access tokens contain the DB session ID,
      deleting this row also causes the existing access
      token to become invalid immediately.
    */

    await prisma.refreshToken.deleteMany({
      where: {
        token:
          refreshToken,
      },
    });


    return res.status(200).json({
      status: "success",

      code:
        "LOGOUT_SUCCESS",

      message:
        "You have been logged out successfully. Please sign in again to continue.",

      action:
        "LOGIN_REQUIRED",

      shouldLogout: true,
    });

  } catch (error) {
    console.error(
      "Logout error:",
      error
    );


    return res.status(500).json({
      status: "error",

      code:
        "LOGOUT_FAILED",

      message:
        "Unable to complete logout.",
    });
  }
};


// ======================================================
// FORGOT PASSWORD - SEND VERIFICATION CODE
// ======================================================

export const sendForgotPasswordCode =
  async (
    req: Request,
    res: Response
  ): Promise<any> => {
    try {
      const email =
        String(
          req.body.email || ""
        ).trim();


      if (!email) {
        return res.status(400).json({
          error:
            "Email is required",
        });
      }


      if (!mailAvailable()) {
        return res.status(503).json({
          error:
            "Email is temporarily unavailable. Please try again later.",
        });
      }


      const emailHash = fingerprint(email.toLowerCase());

      const [cooldown, hourly] = await Promise.all([
        throttleRecord(`forgot:wait:${emailHash}`, 60 * 1000),
        throttleRecord(`forgot:hour:${emailHash}`, HOUR_MS),
      ]);

      if (cooldown > 1) {
        return res.status(429).json({
          error:
            "Please wait before requesting another verification code",

          retryAfterSeconds:
            60,
        });
      }

      if (hourly > 6) {
        return tooMany(res);
      }


      const user =
        await prisma.user.findFirst({
          where: {
            email: {
              equals: email,
              mode:
                "insensitive",
            },
          },
        });


      /*
        Same response when account doesn't exist
        prevents email enumeration.
      */

      if (!user) {
        return res.status(200).json({
          status:
            "success",

          message:
            "If an account exists with this email, a verification code has been sent.",

          resendAfterSeconds:
            60,
        });
      }


      const otp =
        randomInt(
          100000,
          1000000
        ).toString();


      const otpHash =
        await bcrypt.hash(
          otp,
          10
        );


      const otpExpiresAt =
        new Date(
          Date.now() +
            10 * 60 * 1000
        );


      const resendAvailableAt =
        new Date(
          Date.now() +
            60 * 1000
        );


      await prisma.passwordReset.upsert({
        where: {
          userId:
            user.id,
        },

        create: {
          userId:
            user.id,

          otpHash,

          otpExpiresAt,

          otpAttempts:
            0,

          resendAvailableAt,
        },

        update: {
          otpHash,

          otpExpiresAt,

          otpAttempts:
            0,

          resendAvailableAt,

          verifiedAt:
            null,

          resetTokenHash:
            null,

          resetTokenExpiresAt:
            null,
        },
      });


      try {
        await sendPasswordResetEmail(
          user.email,
          otp
        );

      } catch (mailError) {

        console.error(
          "Forgot password email sending failed:",
          mailError
        );


        await prisma.passwordReset.deleteMany({
          where: {
            userId:
              user.id,
          },
        });
      }


      return res.status(200).json({
        status:
          "success",

        message:
          "If an account exists with this email, a verification code has been sent.",

        expiresInSeconds:
          600,

        resendAfterSeconds:
          60,
      });

    } catch (error) {

      console.error(
        "Forgot password send code error:",
        error
      );


      return res.status(500).json({
        error:
          "Internal server error",
      });
    }
  };


// ======================================================
// FORGOT PASSWORD - VERIFY CODE
// ======================================================

export const verifyForgotPasswordCode =
  async (
    req: Request,
    res: Response
  ): Promise<any> => {
    try {
      const email =
        String(
          req.body.email || ""
        ).trim();

      const code =
        String(
          req.body.code || ""
        ).trim();


      if (!email || !code) {
        return res.status(400).json({
          error:
            "Email and verification code are required",
        });
      }


      if (
        !/^\d{6}$/.test(code)
      ) {
        return res.status(400).json({
          error:
            "Verification code must be 6 digits",
        });
      }


      const user =
        await prisma.user.findFirst({
          where: {
            email: {
              equals:
                email,

              mode:
                "insensitive",
            },
          },
        });


      if (!user) {
        return res.status(400).json({
          error:
            "Invalid or expired verification code",
        });
      }


      const passwordReset =
        await prisma.passwordReset.findUnique({
          where: {
            userId:
              user.id,
          },
        });


      if (!passwordReset) {
        return res.status(400).json({
          error:
            "Invalid or expired verification code",
        });
      }


      if (
        passwordReset.verifiedAt
      ) {
        return res.status(400).json({
          error:
            "Verification code has already been used. Please continue resetting your password.",
        });
      }


      if (
        passwordReset
          .otpExpiresAt
          .getTime() <
        Date.now()
      ) {
        await prisma.passwordReset.delete({
          where: {
            userId:
              user.id,
          },
        });


        return res.status(400).json({
          error:
            "Verification code has expired. Please request a new code.",
        });
      }


      const MAX_ATTEMPTS =
        5;


      if (
        passwordReset
          .otpAttempts >=
        MAX_ATTEMPTS
      ) {
        await prisma.passwordReset.delete({
          where: {
            userId:
              user.id,
          },
        });


        return res.status(429).json({
          error:
            "Too many incorrect attempts. Please request a new verification code.",
        });
      }


      const isValidCode =
        await bcrypt.compare(
          code,
          passwordReset.otpHash
        );


      if (!isValidCode) {
        const newAttempts =
          passwordReset.otpAttempts +
          1;


        if (
          newAttempts >=
          MAX_ATTEMPTS
        ) {
          await prisma.passwordReset.delete({
            where: {
              userId:
                user.id,
            },
          });


          return res.status(429).json({
            error:
              "Too many incorrect attempts. Please request a new verification code.",
          });
        }


        await prisma.passwordReset.update({
          where: {
            userId:
              user.id,
          },

          data: {
            otpAttempts:
              newAttempts,
          },
        });


        return res.status(400).json({
          error:
            "Invalid verification code",

          attemptsRemaining:
            MAX_ATTEMPTS -
            newAttempts,
        });
      }


      // Generate temporary password-reset token

      const resetToken =
        randomBytes(32).toString(
          "hex"
        );


      const resetTokenHash =
        createHash("sha256")
          .update(resetToken)
          .digest("hex");


      const resetTokenExpiresAt =
        new Date(
          Date.now() +
            15 * 60 * 1000
        );


      await prisma.passwordReset.update({
        where: {
          userId:
            user.id,
        },

        data: {
          verifiedAt:
            new Date(),

          resetTokenHash,

          resetTokenExpiresAt,

          otpAttempts:
            0,
        },
      });


      return res.status(200).json({
        status:
          "success",

        message:
          "Verification code confirmed",

        resetToken,

        expiresInSeconds:
          900,
      });

    } catch (error) {

      console.error(
        "Forgot password verify code error:",
        error
      );


      return res.status(500).json({
        error:
          "Internal server error",
      });
    }
  };


// ======================================================
// FORGOT PASSWORD - RESET PASSWORD
// ======================================================

export const resetForgotPassword =
  async (
    req: Request,
    res: Response
  ): Promise<any> => {
    try {
      const {
        resetToken,
        newPassword,
        confirmPassword,
      } = req.body;


      if (
        !resetToken ||
        !newPassword ||
        !confirmPassword
      ) {
        return res.status(400).json({
          error:
            "Reset token, new password and confirm password are required",
        });
      }


      if (
        newPassword !==
        confirmPassword
      ) {
        return res.status(400).json({
          error:
            "Passwords do not match",
        });
      }


      const newPasswordError =
        passwordProblem(newPassword);

      if (newPasswordError) {
        return res.status(400).json({
          error:
            newPasswordError,
        });
      }


      const resetTokenHash =
        createHash("sha256")
          .update(
            String(
              resetToken
            )
          )
          .digest("hex");


      const passwordReset =
        await prisma.passwordReset.findFirst({
          where: {
            resetTokenHash,

            verifiedAt: {
              not:
                null,
            },

            resetTokenExpiresAt: {
              gt:
                new Date(),
            },
          },

          include: {
            user:
              true,
          },
        });


      if (!passwordReset) {
        return res.status(400).json({
          error:
            "Invalid or expired password reset request",
        });
      }


      const user =
        passwordReset.user;


      const isSamePassword =
        await bcrypt.compare(
          newPassword,
          user.passwordHash
        );


      if (isSamePassword) {
        return res.status(400).json({
          error:
            "Your new password must be different from your current password",
        });
      }


      const salt =
        await bcrypt.genSalt(10);


      const newPasswordHash =
        await bcrypt.hash(
          newPassword,
          salt
        );


      /*
        Deleting refresh sessions also invalidates
        existing access tokens because middleware now
        verifies the sessionId on every protected request.
      */

      await prisma.$transaction([
        prisma.user.update({
          where: {
            id:
              user.id,
          },

          data: {
            passwordHash:
              newPasswordHash,
          },
        }),


        prisma.refreshToken.deleteMany({
          where: {
            userId:
              user.id,
          },
        }),


        prisma.passwordReset.delete({
          where: {
            userId:
              user.id,
          },
        }),
      ]);


      return res.status(200).json({
        status:
          "success",

        message:
          "Password reset successfully. Please sign in with your new password.",
      });

    } catch (error) {

      console.error(
        "Forgot password reset error:",
        error
      );


      return res.status(500).json({
        error:
          "Internal server error",
      });
    }
  };