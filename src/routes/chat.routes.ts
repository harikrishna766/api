import { Router } from 'express';
import { chatController as c } from '../controllers/chat.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requireJsonBody, validate } from '../middlewares/validate.middleware';
import { asyncHandler as h } from '../utils';
import { chatSchema, optionalSchoolHeadersSchema } from '../validators/chat.validator';

const router = Router();

// School assistant: every signed-in role. Each answer runs the same access checks as the matching API.
router.get('/chatStart', authenticate, h(c.chatStart));
router.post('/chat', authenticate, requireJsonBody, validate({ headers: optionalSchoolHeadersSchema, body: chatSchema }), h(c.chat));

export default router;
