import { Response } from "express";
import { PrismaClient } from "@prisma/client";
import { AuthRequest } from "../middleware/auth.middleware";

import {
  bookablePractitionerWhere,
} from "../services/practitionerVisibility";
import {
  FREE_INTRO_MINUTES,
  getPlatformSettings,
  hasUsedFreeIntro,
  serializable,
} from "../services/platform.service";
import { EncryptionUnavailableError, sealField } from "../utils/messageCrypto";
import { acceptBooking, declineProposal as declineProposalBooking, proposeTime } from "../services/booking.service";
import { addEvent } from "../services/records";
import { handled } from "../utils/handled";

const prisma = new PrismaClient();


// ======================================================
// HELPER
// ======================================================

const cleanString = (
  value: unknown
): string | null => {
  if (typeof value !== "string") {
    return null;
  }

  const cleaned = value.trim();

  return cleaned || null;
};


// ======================================================
// CREATE ENQUIRY
// NORMAL USER -> PRACTITIONER
// ======================================================

export const createEnquiry = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const userId =
      req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        message: "Unauthorized",
      });
    }


    const {
      practitionerId,
      supportTopic,
      message,
      requestedStart,
      requestedEnd,
      timeZone,
      preferredLanguage,
    } = req.body;

    const freeIntro = req.body?.freeIntro === true;


    if (
      !practitionerId ||
      !requestedStart ||
      !requestedEnd ||
      !timeZone
    ) {
      return res.status(400).json({
        message:
          "Practitioner, requested start, requested end and timezone are required",
      });
    }


    const start =
      new Date(requestedStart);

    const end =
      freeIntro
        ? new Date(start.getTime() + FREE_INTRO_MINUTES * 60000)
        : new Date(requestedEnd);


    if (
      Number.isNaN(
        start.getTime()
      ) ||
      Number.isNaN(
        end.getTime()
      )
    ) {
      return res.status(400).json({
        message:
          "Invalid requested session date or time",
      });
    }


    if (end <= start) {
      return res.status(400).json({
        message:
          "Session end time must be after the start time",
      });
    }


    const practitioner =
      await prisma.practitionerProfile.findFirst({
        where: {
          ...bookablePractitionerWhere,

          id: String(
            practitionerId
          ),
        },

        select: {
          id: true,
          userId: true,

          user: {
            select: {
              fullName: true,
            },
          },
        },
      });


    if (!practitioner) {
      return res.status(404).json({
        message:
          "This practitioner is currently unavailable",
      });
    }


    if (
      practitioner.userId ===
      userId
    ) {
      return res.status(400).json({
        message:
          "You cannot send an enquiry to your own practitioner profile",
      });
    }


    const sender =
      await prisma.user.findUnique({
        where: {
          id: userId,
        },

        select: {
          fullName: true,
        },
      });


    const enquiry =
      await serializable(
        async (tx) => {
          if (freeIntro) {
            const settings = await getPlatformSettings(tx);
            if (!settings.freeIntroEnabled || await hasUsedFreeIntro(tx, userId, practitioner.id)) {
              return null;
            }
          }

          const createdEnquiry =
            await tx.marketplaceEnquiry.create({
              data: {
                userId,

                practitionerId:
                  practitioner.id,

                supportTopic:
                  cleanString(
                    supportTopic
                  ),

                message:
                  sealField(cleanString(
                    message
                  )),

                freeIntro,

                requestedStart:
                  start,

                requestedEnd:
                  end,

                timeZone:
                  String(
                    timeZone
                  ),

                preferredLanguage:
                  cleanString(
                    preferredLanguage
                  ),

                status:
                  "PENDING",
              },
            });


          await tx.notification.create({
            data: {
              userId:
                practitioner.userId,

              type:
                "NEW_ENQUIRY",

              title:
                "New enquiry",

              message:
                `${sender?.fullName ||
                "A user"
                } sent you a new session enquiry.`,

              entityType:
                "MARKETPLACE_ENQUIRY",

              entityId:
                createdEnquiry.id,
            },
          });


          await addEvent(tx, createdEnquiry.id, userId, "REQUESTED");

          return createdEnquiry;
        }
      );


    if (!enquiry) {
      return res.status(409).json({
        code: "FREE_INTRO_UNAVAILABLE",
        message: "The free intro session is not available. Choose a standard session.",
      });
    }


    return res.status(201).json({
      message:
        "Enquiry sent",

      enquiry,
    });

  } catch (error) {
    console.error(
      "createEnquiry:",
      error
    );

    if (error instanceof EncryptionUnavailableError) {
      return res.status(503).json({ code: "ENCRYPTION_UNAVAILABLE", message: error.message });
    }

    return res.status(500).json({
      message:
        "Unable to send enquiry",
    });
  }
};


// ======================================================
// GET MY ENQUIRIES
// NORMAL USER ONLY
// ======================================================

export const getMyEnquiries = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const userId =
      req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        message: "Unauthorized",
      });
    }


    const enquiries =
      await prisma.marketplaceEnquiry.findMany({
        where: {
          userId,
        },

        orderBy: {
          updatedAt:
            "desc",
        },

        include: {
          practitioner: {
            select: {
              id: true,
              slug: true,

              practitionerType: true,
              professionalTitle: true,

              profileImageUrl: true,

              location: true,

              sessionDurationMinutes: true,
              sessionPrice: true,
              currency: true,

              user: {
                select: {
                  fullName: true,
                  avatarMode: true,
                  avatarId: true,
                },
              },
            },
          },

          proposals: {
            orderBy: {
              createdAt:
                "desc",
            },
          },

          appointment:
            true,
        },
      });


    return res.status(200).json({
      enquiries,
    });

  } catch (error) {
    console.error(
      "getMyEnquiries:",
      error
    );

    return res.status(500).json({
      message:
        "Unable to load enquiries",
    });
  }
};


// ======================================================
// GET SINGLE USER ENQUIRY
// ======================================================

export const getMyEnquiryById = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const userId =
      req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        message: "Unauthorized",
      });
    }


    const enquiryId =
      String(
        req.params.enquiryId
      );


    const enquiry =
      await prisma.marketplaceEnquiry.findFirst({
        where: {
          id:
            enquiryId,

          userId,
        },

        include: {
          practitioner: {
            select: {
              id: true,
              slug: true,
              practitionerType: true,
              professionalTitle: true,
              profileImageUrl: true,
              sessionDurationMinutes: true,
              sessionPrice: true,
              currency: true,

              user: {
                select: {
                  fullName: true,
                  avatarMode: true,
                  avatarId: true,
                },
              },

              specialties: {
                include: {
                  specialty:
                    true,
                },
              },
            },
          },

          proposals: {
            orderBy: {
              createdAt:
                "desc",
            },
          },

          appointment:
            true,
        },
      });


    if (!enquiry) {
      return res.status(404).json({
        message:
          "Enquiry not found",
      });
    }


    return res.status(200).json({
      enquiry,
    });

  } catch (error) {
    console.error(
      "getMyEnquiryById:",
      error
    );

    return res.status(500).json({
      message:
        "Unable to load enquiry",
    });
  }
};


// ======================================================
// USER PROPOSES / REQUESTS ANOTHER TIME
//
// Used when:
// 1. practitioner proposed a time and user counters
// 2. confirmed appointment exists and user asks to reschedule
//
// -> RESCHEDULE_REQUESTED
// ======================================================

export const proposeAnotherTime = handled(async (req, res) => {
  const result = await proposeTime(
    req.user.userId,
    String(req.params.enquiryId),
    req.body,
    req.params.proposalId ? String(req.params.proposalId) : undefined
  );
  res.status(201).json({ message: "New session time proposed", ...result });
});


// ======================================================
// USER ACCEPTS PRACTITIONER PROPOSAL
//
// Creates appointment if none exists.
// Updates appointment if this was a reschedule.
// ======================================================

export const acceptProposal = handled(async (req, res) => {
  const appointment = await acceptBooking(req.user.userId, String(req.params.enquiryId), {
    proposalId: String(req.params.proposalId),
    expectedTokens: req.body?.expectedTokens,
  });
  res.status(200).json({ message: "Session confirmed", appointment });
});


// ======================================================
// USER DECLINES PRACTITIONER PROPOSAL
//
// Before booking -> enquiry CLOSED.
// Existing booked session -> proposal rejected,
// original appointment remains confirmed.
// ======================================================

export const declineProposal = handled(async (req, res) => {
  const { kept, ...result } = await declineProposalBooking(
    req.user.userId,
    String(req.params.enquiryId),
    String(req.params.proposalId),
    req.body?.message
  );
  res.status(200).json({
    message: kept ? "Reschedule declined. Existing appointment remains confirmed." : "Session proposal declined",
    ...result,
  });
});
