import { Response } from "express";

import {
  MarketplaceEnquiryStatus,
  AppointmentStatus,
  PrismaClient,
} from "@prisma/client";

import {
  AuthRequest,
} from "../middleware/auth.middleware";


import { acceptBooking, declineProposal, declineRequest, proposeTime } from "../services/booking.service";
import { handled } from "../utils/handled";


const prisma =
  new PrismaClient();


const getPractitionerProfile = async (
  userId: string
) => {
  return prisma.practitionerProfile.findUnique({
    where: {
      userId,
    },
  });
};


// ======================================================
// PRACTITIONER OWN PROFILE
// ======================================================

export const getMyPractitionerProfile = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const userId =
      req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        message:
          "Unauthorized",
      });
    }


    const practitioner =
      await prisma.practitionerProfile.findUnique({
        where: {
          userId,
        },

        include: {
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
              homeCountry: true,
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
      });


    if (!practitioner) {
      return res.status(404).json({
        message:
          "Practitioner profile not found",
      });
    }


    const {
      reviewedById: _reviewedById,
      ...ownProfile
    } = practitioner;


    return res.status(200).json({
      practitioner: ownProfile,
    });

  } catch (error) {
    console.error(
      "getMyPractitionerProfile:",
      error
    );

    return res.status(500).json({
      message:
        "Unable to load practitioner profile",
    });
  }
};


// ======================================================
// PRACTITIONER ENQUIRIES
// ======================================================

export const getPractitionerEnquiries = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const userId =
      req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        message:
          "Unauthorized",
      });
    }


    const practitioner =
      await getPractitionerProfile(
        userId
      );


    if (!practitioner) {
      return res.status(403).json({
        message:
          "Practitioner access required",
      });
    }


    const status =
      typeof req.query.status ===
        "string"
        ? req.query.status
        : undefined;


    const allowedStatuses =
      Object.values(
        MarketplaceEnquiryStatus
      );


    if (
      status &&
      !allowedStatuses.includes(
        status as MarketplaceEnquiryStatus
      )
    ) {
      return res.status(400).json({
        message:
          "Invalid enquiry status",
      });
    }


    const enquiries =
      await prisma.marketplaceEnquiry.findMany({
        where: {
          practitionerId:
            practitioner.id,

          ...(status
            ? {
              status:
                status as MarketplaceEnquiryStatus,
            }
            : {}),
        },

        orderBy: {
          updatedAt:
            "desc",
        },

        include: {
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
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
      "getPractitionerEnquiries:",
      error
    );

    return res.status(500).json({
      message:
        "Unable to load enquiries",
    });
  }
};


// ======================================================
// PRACTITIONER GET ONE ENQUIRY
// ======================================================

export const getPractitionerEnquiryById = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const userId =
      req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        message:
          "Unauthorized",
      });
    }


    const practitioner =
      await getPractitionerProfile(
        userId
      );


    if (!practitioner) {
      return res.status(403).json({
        message:
          "Practitioner access required",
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

          practitionerId:
            practitioner.id,
        },

        include: {
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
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
      "getPractitionerEnquiryById:",
      error
    );

    return res.status(500).json({
      message:
        "Unable to load enquiry",
    });
  }
};


// ======================================================
// PRACTITIONER ACCEPTS USER'S ORIGINAL REQUEST
//
// PENDING -> CONFIRMED
// Appointment created directly.
// ======================================================

export const acceptEnquiry = handled(async (req, res) => {
  const appointment = await acceptBooking(req.user.userId, String(req.params.enquiryId));
  res.status(201).json({ message: "Enquiry accepted and session confirmed", appointment });
});


// ======================================================
// PRACTITIONER PROPOSES / COUNTERS SESSION TIME
//
// PENDING
// RESCHEDULE_REQUESTED
// CONFIRMED (rescheduling booked appointment)
//
// -> TIME_PROPOSED
// ======================================================

export const proposeSessionTime = handled(async (req, res) => {
  const { proposal } = await proposeTime(req.user.userId, String(req.params.enquiryId), req.body);
  res.status(201).json({ message: "Session time proposed", proposal });
});


// ======================================================
// PRACTITIONER ACCEPTS USER COUNTER-PROPOSAL
// ======================================================

export const acceptUserProposal = handled(async (req, res) => {
  const appointment = await acceptBooking(req.user.userId, String(req.params.enquiryId), {
    proposalId: String(req.params.proposalId),
  });
  res.status(200).json({ message: "Session confirmed", appointment });
});


// ======================================================
// PRACTITIONER DECLINES USER COUNTER-PROPOSAL
// ======================================================

export const declineUserProposal = handled(async (req, res) => {
  const { kept, ...result } = await declineProposal(
    req.user.userId,
    String(req.params.enquiryId),
    String(req.params.proposalId),
    req.body?.reason
  );
  res.status(200).json({ message: kept ? "Reschedule request declined" : "Session request declined", ...result });
});


// ======================================================
// PRACTITIONER DECLINES ENQUIRY
// ======================================================

export const declineEnquiry = handled(async (req, res) => {
  const enquiry = await declineRequest(req.user.userId, String(req.params.enquiryId), req.body?.reason);
  res.status(200).json({ message: "Enquiry declined", enquiry });
});


// ======================================================
// PRACTITIONER APPOINTMENTS
// ======================================================

export const getPractitionerAppointments = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const userId =
      req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        message:
          "Unauthorized",
      });
    }


    const practitioner =
      await getPractitionerProfile(
        userId
      );


    if (!practitioner) {
      return res.status(403).json({
        message:
          "Practitioner access required",
      });
    }


    const status =
      typeof req.query.status ===
        "string"
        ? req.query.status
        : undefined;


    const allowedStatuses =
      Object.values(
        AppointmentStatus
      );


    if (
      status &&
      !allowedStatuses.includes(
        status as AppointmentStatus
      )
    ) {
      return res.status(400).json({
        message:
          "Invalid appointment status",
      });
    }


    const appointments =
      await prisma.appointment.findMany({
        where: {
          practitionerId:
            practitioner.id,

          ...(status
            ? {
              status:
                status as AppointmentStatus,
            }
            : {}),
        },

        orderBy: {
          scheduledStart:
            "asc",
        },

        include: {
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
            },
          },

          enquiry: {
            select: {
              id: true,
              supportTopic: true,
              status: true,
              message: true,
            },
          },
        },
      });


    return res.status(200).json({
      appointments,
    });

  } catch (error) {
    console.error(
      "getPractitionerAppointments:",
      error
    );

    return res.status(500).json({
      message:
        "Unable to load appointments",
    });
  }
};


// ======================================================
// PRACTITIONER GET SINGLE APPOINTMENT
// ======================================================

export const getPractitionerAppointmentById = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const userId =
      req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        message:
          "Unauthorized",
      });
    }


    const practitioner =
      await getPractitionerProfile(
        userId
      );


    if (!practitioner) {
      return res.status(403).json({
        message:
          "Practitioner access required",
      });
    }


    const appointmentId =
      String(
        req.params.appointmentId
      );


    const appointment =
      await prisma.appointment.findFirst({
        where: {
          id:
            appointmentId,

          practitionerId:
            practitioner.id,
        },

        include: {
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
            },
          },

          enquiry: {
            select: {
              id: true,
              supportTopic: true,
              message: true,
              status: true,
            },
          },
        },
      });


    if (!appointment) {
      return res.status(404).json({
        message:
          "Appointment not found",
      });
    }


    return res.status(200).json({
      appointment,
    });

  } catch (error) {
    console.error(
      "getPractitionerAppointmentById:",
      error
    );

    return res.status(500).json({
      message:
        "Unable to load appointment",
    });
  }
};