import { Router } from 'express';
import { authenticateToken } from '../middleware/auth.middleware';
import {
  personalInvitationLink, prepareSingleInvitation, prepareBulkInvitations,
  invitationInbox, acceptInvitation, trackInvitationOpen,
} from '../controllers/invitation.controller';

const router = Router();
// USER, PRACTITIONER and RESORT_OWNER have equal access: no role restriction.
router.get('/open/:token', trackInvitationOpen);
router.use(authenticateToken);
router.post('/personal-link', personalInvitationLink);
router.get('/inbox', invitationInbox);
router.post('/prepare', prepareSingleInvitation);
router.post('/bulk', prepareBulkInvitations);
router.post('/:id/accept', acceptInvitation);
export default router;
