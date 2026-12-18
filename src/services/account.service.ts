import { fail } from "../controllers/superadmin/shared";
import { serializable, type Tx } from "./platform.service";
import { audit } from "./records";
import { deleteStoredFiles, filesOf } from "./storedFiles.service";

async function moneyHistory(tx: Tx, userId: string) {
  const [payments, payouts, invoices] = await Promise.all([
    tx.marketplacePayment.count({ where: { OR: [{ payerId: userId }, { providerUserId: userId }] } }),
    tx.payoutRequest.count({ where: { userId } }),
    tx.invoice.count({ where: { userId } }),
  ]);
  return payments + payouts + invoices > 0;
}

async function assertNothingInFlight(tx: Tx, userId: string) {
  const [held, payouts] = await Promise.all([
    tx.marketplacePayment.count({ where: { status: "HELD", OR: [{ payerId: userId }, { providerUserId: userId }] } }),
    tx.payoutRequest.count({ where: { userId, status: { in: ["REQUESTED", "APPROVED"] } } }),
  ]);
  if (held || payouts) {
    fail(409, "ACCOUNT_HAS_PENDING_MONEY", "Settle held payments and open payouts before removing this account. You can suspend it in the meantime.", {
      heldPayments: held,
      openPayouts: payouts,
    });
  }
}

async function cancelUpcoming(tx: Tx, userId: string) {
  const upcoming = await tx.appointment.findMany({
    where: { status: "CONFIRMED", scheduledStart: { gt: new Date() }, OR: [{ userId }, { practitioner: { userId } }] },
    select: { id: true, enquiryId: true },
  });
  await tx.appointment.updateMany({ where: { id: { in: upcoming.map((item) => item.id) } }, data: { status: "CANCELLED", cancelledAt: new Date() } });
  await tx.marketplaceEnquiry.updateMany({
    where: { OR: [{ id: { in: upcoming.map((item) => item.enquiryId) } }, { status: { in: ["PENDING", "TIME_PROPOSED", "RESCHEDULE_REQUESTED"] }, OR: [{ userId }, { practitioner: { userId } }] }] },
    data: { status: "CLOSED" },
  });
}

async function removePersonalRecords(tx: Tx, userId: string, email: string) {
  await tx.authOtp.deleteMany({ where: { OR: [{ userId }, { email: { equals: email, mode: "insensitive" } }] } });
  await tx.marketplaceInvitation.deleteMany({ where: { OR: [{ recipientUserId: userId }, { recipientEmail: { equals: email, mode: "insensitive" } }] } });
  await tx.emergencyAlert.deleteMany({ where: { userId } });
  await tx.dailyFitnessStat.deleteMany({ where: { userId } });
  await tx.workoutLog.deleteMany({ where: { userId } });
  await tx.vREquipment.deleteMany({ where: { userId } });
  await tx.challengeProgress.deleteMany({ where: { userId } });
  await tx.userPresence.deleteMany({ where: { userId } });
  await tx.programmeEnrolment.deleteMany({ where: { userId } });
  await tx.activityEvent.deleteMany({ where: { userId } });
  await tx.resortReservation.updateMany({ where: { userId }, data: { userId: null } });
}

async function removeResorts(tx: Tx, userId: string) {
  const properties = await tx.resortProperty.findMany({ where: { owner: { userId } }, select: { id: true, events: { select: { id: true } } } });
  const propertyId = { in: properties.map((item) => item.id) };
  const eventIds = properties.flatMap((item) => item.events.map((event) => event.id));
  await tx.programmeEnrolment.deleteMany({ where: { source: "RESORT", targetId: { in: eventIds } } });
  await tx.resortReservation.deleteMany({ where: { propertyId } });
  await tx.resortRoomBlock.deleteMany({ where: { propertyId } });
  await tx.resortEventRoomHold.deleteMany({ where: { propertyId } });
  await tx.resortEvent.deleteMany({ where: { propertyId } });
  await tx.resortRoomUnit.deleteMany({ where: { propertyId } });
  await tx.resortProperty.deleteMany({ where: { id: propertyId } });
}

async function removeProgrammes(tx: Tx, userId: string) {
  const profile = await tx.practitionerProfile.findUnique({ where: { userId }, select: { id: true } });
  if (!profile) return null;
  const programmes = await tx.programme.findMany({ where: { practitionerId: profile.id }, select: { id: true } });
  await tx.programmeEnrolment.deleteMany({ where: { source: "PRACTITIONER", targetId: { in: programmes.map((item) => item.id) } } });
  await tx.programme.deleteMany({ where: { practitionerId: profile.id } });
  return profile.id;
}

async function deleteAccount(tx: Tx, userId: string, email: string) {
  const practitionerId = await removeProgrammes(tx, userId);
  const bookings = practitionerId ? { OR: [{ userId }, { practitionerId }] } : { userId };
  await tx.appointment.deleteMany({ where: bookings });
  await tx.marketplaceEnquiry.deleteMany({ where: bookings });
  await removeResorts(tx, userId);
  await removePersonalRecords(tx, userId, email);
  await tx.user.delete({ where: { id: userId } });
}

async function eraseAccount(tx: Tx, userId: string, email: string) {
  await cancelUpcoming(tx, userId);
  const practitionerId = await removeProgrammes(tx, userId);
  await removeResorts(tx, userId);
  await removePersonalRecords(tx, userId, email);

  await tx.moodLog.deleteMany({ where: { userId } });
  await tx.habit.deleteMany({ where: { userId } });
  await tx.dailyPlan.deleteMany({ where: { userId } });
  await tx.dayTemplate.deleteMany({ where: { userId } });
  await tx.dailyWorkHours.deleteMany({ where: { userId } });
  await tx.workSession.deleteMany({ where: { userId } });
  await tx.googleCalendarConnection.deleteMany({ where: { userId } });
  await tx.fitnessWorkoutSession.deleteMany({ where: { userId } });
  await tx.socialConnection.deleteMany({ where: { userId } });
  await tx.blog.deleteMany({ where: { authorId: userId } });
  await tx.marketplaceExperience.deleteMany({ where: { authorId: userId } });
  await tx.wellbeingSubmission.deleteMany({ where: { userId } });
  await tx.journalEntry.deleteMany({ where: { userId } });
  await tx.psychometricDisclaimerAcknowledgement.deleteMany({ where: { userId } });
  await tx.psychometricAttempt.deleteMany({ where: { userId } });
  await tx.notification.deleteMany({ where: { userId } });
  await tx.marketplaceInvitation.deleteMany({ where: { senderId: userId } });
  await tx.sessionMessage.deleteMany({ where: { senderId: userId } });
  await tx.marketplaceEnquiry.updateMany({ where: { userId }, data: { message: null, supportTopic: null } });
  await tx.family.deleteMany({ where: { ownerId: userId } });
  await tx.familyMember.deleteMany({ where: { userId } });
  await tx.moodPromptState.deleteMany({ where: { userId } });
  await tx.passwordReset.deleteMany({ where: { userId } });
  await tx.refreshToken.deleteMany({ where: { userId } });
  await tx.siteAccessPass.deleteMany({ where: { userId } });
  if (practitionerId) {
    await tx.practitionerDocument.deleteMany({ where: { practitionerId } });
    await tx.practitionerQualification.deleteMany({ where: { practitionerId } });
    await tx.practitionerService.deleteMany({ where: { practitionerId } });
    await tx.practitionerSchedule.deleteMany({ where: { practitionerId } });
    await tx.practitionerSpecialty.deleteMany({ where: { practitionerId } });
    await tx.practitionerProfile.update({
      where: { id: practitionerId },
      data: {
        slug: `removed-${practitionerId}`, shortBio: null, about: null, location: null, profileImageUrl: null, profileImagePathname: null,
        qualificationSummary: null, professionalTitle: null, practitionerType: null, experienceYears: null, languages: [], rejectionReason: null, websiteUrl: null, instagramUrl: null, facebookUrl: null, youtubeUrl: null,
        isVisible: false, acceptingNewClients: false,
      },
    });
  }
  await tx.user.update({
    where: { id: userId },
    data: {
      email: `removed-${userId}@removed.invalid`, fullName: "Removed user", passwordHash: "removed", status: "REMOVED", removedAt: new Date(),
      rank: null, vessel: null, contractStart: null, contractEnd: null, homeCountry: null, contactNumber: null,
      emergencyContactName: null, emergencyContactRelationship: null, emergencyContactNumber: null,
      avatarMode: "INITIALS", avatarId: null, companyId: null, companyJoinedAt: null,
    },
  });
}

export async function removeAccount(actorId: string, userId: string, reason: string) {
  const { files, ...result } = await serializable(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, email: true, role: true, status: true } });
    if (!user || user.status === "REMOVED") return fail(404, "NOT_FOUND", "User not found.");
    if (user.id === actorId) return fail(409, "CANNOT_REMOVE_SELF", "You cannot remove your own account.");
    if (user.role === "SUPER_ADMIN") return fail(409, "CANNOT_REMOVE_ADMIN", "Super admin accounts cannot be removed here.");
    await assertNothingInFlight(tx, userId);
    const keepRecords = await moneyHistory(tx, userId);
    const files = await filesOf(tx, userId);
  await tx.company.updateMany({ where: { adminUserId: userId }, data: { adminUserId: null } });
  await tx.companyTokenAllocationUser.updateMany({ where: { userId }, data: { userName: "Removed user" } });
  await tx.companyInvite.updateMany({ where: { acceptedUserId: userId }, data: { email: `removed-${userId}@removed.invalid`, name: null } });
    if (keepRecords) await eraseAccount(tx, userId, user.email);
    else await deleteAccount(tx, userId, user.email);
    await audit(tx, {
      actorId, action: "ACCOUNT_REMOVED", targetType: "USER", targetId: userId, reason,
      after: { role: user.role, financialRecordsKept: keepRecords },
    });
    return { id: userId, removed: true, financialRecordsKept: keepRecords, files };
  });
  return { ...result, files: await deleteStoredFiles(files) };
}
