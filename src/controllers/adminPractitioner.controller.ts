import { Response } from "express";
import {
  PractitionerApprovalStatus,
  PrismaClient,
} from "@prisma/client";

import { AuthRequest } from "../middleware/auth.middleware";
import { resolveTransition } from "../services/practitionerVisibility";
import { createPrivateDocumentDownload } from "./practitionerOnboarding.controller";

import { audit } from "../services/records";

const prisma = new PrismaClient();


// ======================================================
// SUPER_ADMIN PRACTITIONER MODERATION
//
// Authentication and the SUPER_ADMIN role check are applied
// where the router is mounted. Select only what a reviewer
// needs: never wellbeing, seafarer or emergency data.
// ======================================================

const listSelect = {
  id: true,
  slug: true,
  approvalStatus: true,
  isVisible: true,
  onboardingCompleted: true,
  submittedAt: true,
  updatedAt: true,
  practitionerType: true,
  professionalTitle: true,
  location: true,
  user: {
    select: {
      fullName: true,
      email: true,
    },
  },
};


const detailSelect = {
  ...listSelect,
  shortBio: true,
  about: true,
  languages: true,
  experienceYears: true,
  qualificationSummary: true,
  profileImageUrl: true,
  websiteUrl: true,
  instagramUrl: true,
  facebookUrl: true,
  youtubeUrl: true,
  sessionDurationMinutes: true,
  sessionPrice: true,
  currency: true,
  acceptingNewClients: true,
  approvedAt: true,
  rejectionReason: true,
  reviewedAt: true,
  reviewedById: true,
  createdAt: true,
  user: {
    select: {
      fullName: true,
      email: true,
      contactNumber: true,
      avatarMode: true,
      avatarId: true,
    },
  },
  specialties: {
    select: {
      specialty: {
        select: { id: true, name: true },
      },
    },
  },
  qualifications: {
    select: {
      id: true,
      qualificationName: true,
      institution: true,
      year: true,
    },
    orderBy: { createdAt: "asc" as const },
  },
  documents: {
    select: {
      id: true,
      fileName: true,
      contentType: true,
      sizeBytes: true,
      documentType: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" as const },
  },
};


const findDetail = (id: string) =>
  prisma.practitionerProfile.findUnique({
    where: { id },
    select: detailSelect,
  });


const serverError = (
  res: Response,
  context: string,
  error: unknown,
  message: string
) => {
  console.error(`${context}:`, error);
  return res.status(500).json({ message });
};


export const listPractitionersForReview = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const status = String(req.query.status || "PENDING_REVIEW")
      .trim()
      .toUpperCase();

    const validStatuses: string[] = Object.values(PractitionerApprovalStatus);

    if (status !== "ALL" && !validStatuses.includes(status)) {
      return res.status(400).json({ message: "Unknown status filter" });
    }

    const page = Math.max(Math.floor(Number(req.query.page)) || 1, 1);
    const limit = Math.min(
      Math.max(Math.floor(Number(req.query.limit)) || 20, 1),
      50
    );

    const where: any = { user: { role: "PRACTITIONER", status: { not: "REMOVED" } } };

    if (status !== "ALL") {
      where.approvalStatus = status;
    }

    const search = String(req.query.search || "").trim().slice(0, 100);

    if (search) {
      const contains = { contains: search, mode: "insensitive" as const };

      where.OR = [
        { user: { fullName: contains } },
        { user: { email: contains } },
        { professionalTitle: contains },
      ];
    }

    const [practitioners, total] = await Promise.all([
      prisma.practitionerProfile.findMany({
        where,
        select: listSelect,
        orderBy:
          status === "PENDING_REVIEW"
            ? [{ submittedAt: "asc" }, { id: "asc" }]
            : [{ updatedAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.practitionerProfile.count({ where }),
    ]);

    return res.status(200).json({
      practitioners,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    return serverError(
      res,
      "listPractitionersForReview",
      error,
      "Unable to load practitioners"
    );
  }
};


export const getPractitionerForReview = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const practitioner = await findDetail(String(req.params.practitionerId));

    if (!practitioner) {
      return res.status(404).json({ message: "Practitioner not found" });
    }

    return res.status(200).json({ practitioner });
  } catch (error) {
    return serverError(
      res,
      "getPractitionerForReview",
      error,
      "Unable to load practitioner"
    );
  }
};


export const getReviewDocumentDownloadUrl = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const document = await prisma.practitionerDocument.findFirst({
      where: {
        id: String(req.params.documentId),
        practitionerId: String(req.params.practitionerId),
      },
      select: { blobPathname: true },
    });

    if (!document) {
      return res.status(404).json({ message: "Document not found" });
    }

    const storeId = process.env.PRACTITIONER_DOCUMENT_STORE_ID;

    if (!storeId) {
      return res.status(500).json({
        message: "Practitioner document Blob store is not connected",
      });
    }

    return res
      .status(200)
      .json(
        await createPrivateDocumentDownload(storeId, document.blobPathname)
      );
  } catch (error) {
    return serverError(
      res,
      "getReviewDocumentDownloadUrl",
      error,
      "Unable to open document"
    );
  }
};


export const moderatePractitioner = async (
  req: AuthRequest,
  res: Response
) => {
  try {
    const id = String(req.params.practitionerId);
    const body = req.body || {};
    const expectedUpdatedAt = new Date(String(body.expectedUpdatedAt || ""));

    if (Number.isNaN(expectedUpdatedAt.getTime())) {
      return res.status(400).json({ message: "expectedUpdatedAt is required" });
    }

    const profile = await prisma.practitionerProfile.findUnique({
      where: { id },
      select: {
        approvalStatus: true,
        onboardingCompleted: true,
        approvedAt: true,
      },
    });

    if (!profile) {
      return res.status(404).json({ message: "Practitioner not found" });
    }

    const transition = resolveTransition(profile, body.action, {
      reason: body.reason,
      publish: body.publish,
      reviewerId: req.user!.userId,
    });

    if (transition.error) {
      return res.status(transition.error.status).json({
        code: transition.error.code,
        message: transition.error.message,
      });
    }

    // Applies only if the profile is still what the reviewer saw.
    const result = await prisma.$transaction(async (tx) => {
      const changed = await tx.practitionerProfile.updateMany({
        where: {
          id,
          approvalStatus: profile.approvalStatus,
          updatedAt: expectedUpdatedAt,
        },
        data: transition.data,
      });
      if (changed.count) {
        await audit(tx, {
          actorId: req.user!.userId,
          action: `PRACTITIONER_${String(body.action || "").toUpperCase()}`,
          targetType: "PRACTITIONER",
          targetId: id,
          reason: String(body.reason || "").trim().slice(0, 500) || "No reason entered",
          before: { approvalStatus: profile.approvalStatus },
          after: transition.data,
        });
      }
      return changed;
    });

    if (result.count === 0) {
      return res.status(409).json({
        code: "STALE_PROFILE",
        message:
          "This profile changed after you opened it. Review it again before deciding.",
      });
    }

    return res.status(200).json({
      message: "Practitioner updated",
      practitioner: await findDetail(id),
    });
  } catch (error) {
    return serverError(
      res,
      "moderatePractitioner",
      error,
      "Unable to update practitioner"
    );
  }
};
