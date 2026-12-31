import { Router } from 'express';
import {  updateProfile, getMyProfile, getMyGender, setMyGender } from '../controllers/profile.controller';
import { authenticateToken } from '../middleware/auth.middleware';

const router = Router();


// Update an existing profile (PATCH /api/profile)
router.patch('/', authenticateToken, updateProfile);

// Get user profile detail
router.get('/', authenticateToken, getMyProfile);

// Gender used by the mood check-in (GET / PUT /api/profile/gender)
router.get('/gender', authenticateToken, getMyGender);
router.put('/gender', authenticateToken, setMyGender);

export default router;