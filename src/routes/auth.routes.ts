import { Router } from 'express';
import { authController } from '../controllers/auth.controller';
import { authenticateAllowingPasswordChange } from '../middlewares/auth.middleware';
import {
  changePasswordRateLimiter,
  loginAccountRateLimiter,
  loginIpRateLimiter,
} from '../middlewares/security.middleware';
import { validate } from '../middlewares/validate.middleware';
import { asyncHandler } from '../utils';
import { changePasswordSchema, loginSchema } from '../validators/auth.validator';

const router = Router();

router.post(
  '/login',
  loginIpRateLimiter,
  loginAccountRateLimiter,
  validate({ body: loginSchema }),
  asyncHandler(authController.login),
);

// Revokes the token sent with this request. Allowed before the first password change too.
router.post('/logout', authenticateAllowingPasswordChange, asyncHandler(authController.logout));

router.post(
  '/change-password',
  authenticateAllowingPasswordChange,
  changePasswordRateLimiter,
  validate({ body: changePasswordSchema }),
  asyncHandler(authController.changePassword),
);

export default router;
