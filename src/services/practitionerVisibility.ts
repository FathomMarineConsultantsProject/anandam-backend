// ======================================================
// PRACTITIONER ELIGIBILITY, MODERATION AND PUBLIC DATA
//
// Pure module: no database client. Every public listing,
// profile, enquiry and moderation rule comes from here.
// ======================================================

import type { Prisma } from "@prisma/client";


// PUBLIC: may be shown to marketplace users.
export const publicPractitionerWhere: Prisma.PractitionerProfileWhereInput = {
  approvalStatus: "APPROVED",
  isVisible: true,
  onboardingCompleted: true,
  user: { role: "PRACTITIONER", status: "ACTIVE" },
};


// BOOKABLE: listed, and may receive a new enquiry.
export const bookablePractitionerWhere: Prisma.PractitionerProfileWhereInput = {
  ...publicPractitionerWhere,
  isCreator: false,
  acceptingNewClients: true,
};


// ENGAGE: may create new proposals / appointments on an
// existing enquiry. Hiding a profile does not strand an
// open negotiation; rejection or suspension stops it.
export const canEngage = (
  practitioner: { approvalStatus?: string; role?: string } | null | undefined
): boolean =>
  practitioner?.approvalStatus === "APPROVED" &&
  practitioner?.role === "PRACTITIONER";


export const NOT_APPROVED_RESPONSE = {
  code: "PRACTITIONER_NOT_APPROVED",
  message: "This practitioner is currently unavailable for new sessions",
};


// Allow-list. Never replace with `include` on a public route.
export const publicPractitionerSelect = {
  id: true,
  slug: true,
  practitionerType: true,
  professionalTitle: true,
  shortBio: true,
  about: true,
  location: true,
  profileImageUrl: true,
  experienceYears: true,
  languages: true,
  qualificationSummary: true,
  qualifications: {
    select: {
      id: true,
      qualificationName: true,
      institution: true,
      year: true,
    },
    orderBy: { createdAt: "asc" as const },
  },
  websiteUrl: true,
  instagramUrl: true,
  facebookUrl: true,
  youtubeUrl: true,
  sessionDurationMinutes: true,
  sessionPrice: true,
  currency: true,
  acceptingNewClients: true,
  user: {
    select: {
      fullName: true,
      avatarMode: true,
      avatarId: true,
    },
  },
  specialties: {
    select: {
      specialty: {
        select: {
          id: true,
          slug: true,
          name: true,
          description: true,
        },
      },
    },
  },
};


export const sanitizeExternalUrl = (value: unknown): string | null => {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();

  if (!trimmed || /\s/.test(trimmed)) {
    return null;
  }

  // "name:" without digits after it is a scheme; "host:8080" is a port.
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(trimmed);
  const candidate = hasScheme
    ? trimmed
    : `https://${trimmed.replace(/^\/+/, "")}`;

  try {
    const url = new URL(candidate);

    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }

    if (!url.hostname.includes(".") || url.username || url.password) {
      return null;
    }

    return url.href;
  } catch {
    return null;
  }
};


// Field-by-field copy: anything not named here cannot leak.
export const toPublicPractitioner = (row: any) => ({
  id: row.id,
  slug: row.slug,
  practitionerType: row.practitionerType,
  professionalTitle: row.professionalTitle,
  shortBio: row.shortBio,
  about: row.about,
  location: row.location,
  profileImageUrl: row.profileImageUrl,
  experienceYears: row.experienceYears,
  languages: row.languages || [],
  qualificationSummary: row.qualificationSummary,
  // Display strings: the currently deployed profile page renders each
  // entry directly and crashes on objects.
  qualifications: Array.from(
    new Set<string>(
      (row.qualifications || [])
        .map((item: any) =>
          [item.qualificationName, item.institution, item.year]
            .filter(Boolean)
            .join(", ")
        )
        .filter(Boolean)
    )
  ),
  websiteUrl: sanitizeExternalUrl(row.websiteUrl),
  instagramUrl: sanitizeExternalUrl(row.instagramUrl),
  facebookUrl: sanitizeExternalUrl(row.facebookUrl),
  youtubeUrl: sanitizeExternalUrl(row.youtubeUrl),
  sessionDurationMinutes: row.sessionDurationMinutes,
  sessionPrice: row.sessionPrice,
  currency: row.currency,
  acceptingNewClients: row.acceptingNewClients,
  user: {
    fullName: row.user?.fullName,
    avatarMode: row.user?.avatarMode,
    avatarId: row.user?.avatarId,
  },
  specialties: (row.specialties || []).map((item: any) => ({
    specialty: {
      id: item.specialty?.id,
      slug: item.specialty?.slug,
      name: item.specialty?.name,
      description: item.specialty?.description,
    },
  })),
});


export type ModerationAction =
  | "APPROVE"
  | "REJECT"
  | "SUSPEND"
  | "REINSTATE"
  | "PUBLISH"
  | "UNPUBLISH";


const REQUIRED_STATUS: Record<ModerationAction, string> = {
  APPROVE: "PENDING_REVIEW",
  REJECT: "PENDING_REVIEW",
  SUSPEND: "APPROVED",
  REINSTATE: "SUSPENDED",
  PUBLISH: "APPROVED",
  UNPUBLISH: "APPROVED",
};


const MAX_REASON_LENGTH = 1000;


export const resolveTransition = (
  profile: {
    approvalStatus: string;
    onboardingCompleted?: boolean;
    approvedAt?: Date | null;
  },
  action: unknown,
  options: {
    reason?: unknown;
    publish?: unknown;
    now?: Date;
    reviewerId: string;
  }
): {
  data?: Record<string, any>;
  error?: { status: number; code: string; message: string };
} => {
  const fail = (status: number, code: string, message: string) => ({
    error: { status, code, message },
  });

  if (
    typeof action !== "string" ||
    !Object.prototype.hasOwnProperty.call(REQUIRED_STATUS, action)
  ) {
    return fail(400, "INVALID_ACTION", "Unknown moderation action");
  }

  const moderation = action as ModerationAction;

  if (
    options.publish !== undefined &&
    typeof options.publish !== "boolean"
  ) {
    return fail(400, "INVALID_PUBLISH", "publish must be true or false");
  }

  const reason =
    typeof options.reason === "string" ? options.reason.trim() : "";

  if (reason.length > MAX_REASON_LENGTH) {
    return fail(
      400,
      "INVALID_REASON",
      `Reason must be ${MAX_REASON_LENGTH} characters or fewer`
    );
  }

  if (moderation === "REJECT" && !reason) {
    return fail(400, "REASON_REQUIRED", "A rejection reason is required");
  }

  const invalid = () =>
    fail(
      409,
      "INVALID_TRANSITION",
      `This action is not available while the profile is ${profile.approvalStatus}`
    );

  if (profile.approvalStatus !== REQUIRED_STATUS[moderation]) {
    return invalid();
  }

  if (moderation === "APPROVE" && !profile.onboardingCompleted) {
    return invalid();
  }

  if (moderation === "REINSTATE" && !profile.approvedAt) {
    return invalid();
  }

  const now = options.now || new Date();

  const data: Record<string, any> = {
    reviewedAt: now,
    reviewedById: options.reviewerId,
  };

  switch (moderation) {
    case "APPROVE":
      data.approvalStatus = "APPROVED";
      data.isVisible = options.publish !== false;
      data.approvedAt = now;
      data.rejectionReason = null;
      break;

    case "REJECT":
      data.approvalStatus = "REJECTED";
      data.isVisible = false;
      data.rejectionReason = reason;
      break;

    case "SUSPEND":
      data.approvalStatus = "SUSPENDED";
      data.isVisible = false;
      data.rejectionReason = reason || null;
      break;

    case "REINSTATE":
      data.approvalStatus = "APPROVED";
      data.isVisible = false;
      data.rejectionReason = null;
      break;

    case "PUBLISH":
      data.isVisible = true;
      break;

    case "UNPUBLISH":
      data.isVisible = false;
      break;
  }

  return { data };
};
