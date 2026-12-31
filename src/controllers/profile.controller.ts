import { Response } from "express";
import { PrismaClient, Prisma, Gender } from "@prisma/client";
import { AuthRequest } from "../middleware/auth.middleware";

const prisma = new PrismaClient();


// ======================================================
// HELPER - PARSE OPTIONAL DATE
// ======================================================

const parseOptionalDate = (
  value: unknown
): Date | null | undefined => {
  // Field was not sent at all -> don't update it
  if (value === undefined) {
    return undefined;
  }

  // Empty value/null -> clear existing date
  if (value === null || value === "") {
    return null;
  }

  const date = new Date(String(value));

  if (Number.isNaN(date.getTime())) {
    throw new Error("INVALID_DATE");
  }

  return date;
};


// ======================================================
// HELPER - PARSE GENDER
// ======================================================

const parseGender = (value: unknown): Gender | null | undefined => {
  if (value === null || value === "") return null;
  const v = String(value).trim().toUpperCase();
  if (v === "MALE" || v === "FEMALE") return v as Gender;
  return undefined;
};


// ======================================================
// UPDATE PROFILE
function withPhoto<T extends { role: string; avatarMode: string; practitionerProfile: { profileImageUrl: string | null } | null }>(user: T) {
  const { practitionerProfile, ...data } = user;
  if (data.role !== "PRACTITIONER") return data;
  const photo = practitionerProfile?.profileImageUrl || null;
  const shown = data.avatarMode !== "AVATAR" ? photo : null;
  return { ...data, hasPhoto: Boolean(photo), ...(shown ? { profileImage: shown } : {}) };
}


// ======================================================

export const updateProfile = async (
  req: AuthRequest,
  res: Response
): Promise<any> => {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        error: "Unauthorized access",
      });
    }

    const {
      fullName,
      email,
      rank,
      vessel,

      contractStart,
      contractEnd,

      contactNumber,

      emergencyContactName,
      emergencyContactRelationship,
      emergencyContactNumber,

      homeCountry,

      avatarMode,
      avatarId,
      gender,
    } = req.body;


    // ==================================================
    // EMAIL NORMALIZATION
    // ==================================================

    const normalizedEmail =
      email !== undefined
        ? String(email).trim().toLowerCase()
        : undefined;

    if (
      normalizedEmail !== undefined &&
      !normalizedEmail
    ) {
      return res.status(400).json({
        error: "Email cannot be empty",
      });
    }


    // ==================================================
    // AVATAR VALIDATION
    // ==================================================

    if (
      avatarMode !== undefined &&
      !["INITIALS", "AVATAR"].includes(avatarMode)
    ) {
      return res.status(400).json({
        error:
          "avatarMode must be either INITIALS or AVATAR",
      });
    }

    if (
      avatarMode === "AVATAR" &&
      !avatarId
    ) {
      return res.status(400).json({
        error:
          "avatarId is required when avatarMode is AVATAR",
      });
    }


    let parsedGender: Gender | null | undefined;
    if (gender !== undefined) {
      parsedGender = parseGender(gender);
      if (parsedGender === undefined) {
        return res.status(400).json({
          error: "gender must be MALE or FEMALE",
        });
      }
    }


    // ==================================================
    // DATE VALIDATION
    // ==================================================

    let parsedContractStart:
      | Date
      | null
      | undefined;

    let parsedContractEnd:
      | Date
      | null
      | undefined;

    try {
      parsedContractStart =
        parseOptionalDate(contractStart);

      parsedContractEnd =
        parseOptionalDate(contractEnd);
    } catch {
      return res.status(400).json({
        error: "Invalid contract date",
      });
    }


    // ==================================================
    // UPDATE USER
    // ==================================================

    const updatedUser = await prisma.user.update({
      where: {
        id: userId,
      },

      data: {
        fullName,
        email: normalizedEmail,

        rank,
        vessel,

        contractStart: parsedContractStart,
        contractEnd: parsedContractEnd,

        contactNumber,

        emergencyContactName,
        emergencyContactRelationship,
        emergencyContactNumber,

        homeCountry,

        avatarMode,

        gender: parsedGender,

        /*
          If user clicks "Use Initials",
          remove the previously selected avatar.
        */
        avatarId:
          avatarMode === "INITIALS"
            ? null
            : avatarId,
      },

      select: {
        id: true,

        fullName: true,
        email: true,

        contactNumber: true,

        emergencyContactName: true,
        emergencyContactRelationship: true,
        emergencyContactNumber: true,

        contractStart: true,
        contractEnd: true,

        vessel: true,
        rank: true,

        homeCountry: true,

        avatarMode: true,
        avatarId: true,
        gender: true,

        createdAt: true,
        updatedAt: true,

        role: true,

        practitionerProfile: {
          select: { profileImageUrl: true },
        },
      },
    });

    return res.status(200).json({
      status: "success",
      message: "Profile updated successfully",
      data: withPhoto(updatedUser),
    });

  } catch (error) {

    // Duplicate email
    if (
      error instanceof
        Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return res.status(409).json({
        error:
          "This email address is already in use",
      });
    }

    console.error(
      "Update profile error:",
      error
    );

    return res.status(500).json({
      error: "Failed to update profile",
    });
  }
};


// ======================================================
// GET MY PROFILE
// ======================================================

export const getMyProfile = async (
  req: AuthRequest,
  res: Response
): Promise<any> => {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        error: "Unauthorized access",
      });
    }

    const userProfile =
      await prisma.user.findUnique({
        where: {
          id: userId,
        },

        select: {
          id: true,

          fullName: true,
          email: true,

          contactNumber: true,

          emergencyContactName: true,
          emergencyContactRelationship: true,
          emergencyContactNumber: true,

          contractStart: true,
          contractEnd: true,

          vessel: true,
          rank: true,

          homeCountry: true,

          avatarMode: true,
          avatarId: true,
        gender: true,

          createdAt: true,
          updatedAt: true,

          role: true,

          practitionerProfile: {
            select: { profileImageUrl: true },
          },
        },
      });

    if (!userProfile) {
      return res.status(404).json({
        error: "User not found",
      });
    }

    return res.status(200).json({
      status: "success",
      data: withPhoto(userProfile),
    });

  } catch (error) {
    console.error(
      "Fetch profile error:",
      error
    );

    return res.status(500).json({
      error: "Failed to fetch profile",
    });
  }
};

// ======================================================
// GET MY GENDER
// ======================================================

export const getMyGender = async (
  req: AuthRequest,
  res: Response
): Promise<any> => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized access" });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { gender: true },
    });

    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    return res.status(200).json({
      status: "success",
      data: {
        gender: user.gender,
        hasGender: user.gender !== null,
      },
    });
  } catch (error) {
    console.error("Fetch gender error:", error);
    return res.status(500).json({ error: "Failed to fetch gender" });
  }
};


// ======================================================
// SET MY GENDER
// ======================================================

export const setMyGender = async (
  req: AuthRequest,
  res: Response
): Promise<any> => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized access" });
    }

    const parsed = parseGender(req.body?.gender);
    if (parsed === undefined) {
      return res.status(400).json({ error: "gender must be MALE or FEMALE" });
    }

    const user = await prisma.user.update({
      where: { id: userId },
      data: { gender: parsed },
      select: { gender: true },
    });

    return res.status(200).json({
      status: "success",
      message: "Gender updated successfully",
      data: {
        gender: user.gender,
        hasGender: user.gender !== null,
      },
    });
  } catch (error) {
    console.error("Update gender error:", error);
    return res.status(500).json({ error: "Failed to update gender" });
  }
};
