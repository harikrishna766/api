import { Request, Response } from 'express';
import { HTTP_STATUS } from '../constants/http-status';
import { chatService } from '../services/chat/chat.service';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import type { ChatBody } from '../validators/chat.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

const send = <T>(res: Response, message: string, data: T): void => {
  const body: ApiSuccessResponse<T> = { success: true, message, data };
  res.status(HTTP_STATUS.OK).json(body);
};
const me = (req: Request) => {
  if (!req.user) throw ApiError.unauthorized();
  return req.user;
};
/** Both school headers present and valid -> that school; otherwise the user's own. */
const schoolHeaders = (req: Request) => {
  const parsed = schoolHeadersSchema.safeParse(req.headers);
  return parsed.success ? parsed.data : null;
};

export const chatController = {
  chatStart: async (req: Request, res: Response) => send(res, 'Assistant ready', await chatService.start(me(req))),
  chat: async (req: Request, res: Response) => send(res, 'Answered', await chatService.ask(req.body as ChatBody, schoolHeaders(req), me(req))),
};
