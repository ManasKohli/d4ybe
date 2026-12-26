import { Router, type Request } from 'express';
import { AppError } from '../../errors/app-error.js';
import { uploadUrlBody, type UploadUrlBody } from '../../lib/storage.js';
import { validate } from '../../middleware/validate.js';
import {
  answerParams,
  completeBody,
  draftBody,
  hoursBody,
  idParams,
  type AnswerParams,
  type CompleteBody,
  type DraftBody,
  type HoursBody,
  type IdParams,
} from './mentor.schemas.js';
import type { MentorService } from './mentor.service.js';

function mentorId(req: Request): string {
  if (!req.user) throw AppError.unauthorized();
  return req.user.id;
}

/** Mounted behind requireRole('mentor') in src/routes/index.ts. */
export function createMentorRouter(mentor: MentorService): Router {
  const router = Router();

  router.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    await mentor.requireCleared(mentorId(req));
    next();
  });

  router.get('/dashboard', async (req, res) => {
    res.json(await mentor.getDashboard(mentorId(req)));
  });

  router.get('/reviews', async (req, res) => {
    res.json(await mentor.getReviews(mentorId(req)));
  });

  router.get('/reviews/:id', validate({ params: idParams }), async (req, res) => {
    const { id } = req.params as IdParams;
    res.json(await mentor.getReview(mentorId(req), id));
  });

  router.put('/reviews/:id', validate({ params: idParams, body: draftBody }), async (req, res) => {
    const { id } = req.params as IdParams;
    res.json(await mentor.saveDraft(mentorId(req), id, req.body as DraftBody));
  });

  router.get('/reviews/:id/answers/:answerId/file', validate({ params: answerParams }), async (req, res) => {
    const { id, answerId } = req.params as AnswerParams;
    res.json(await mentor.getAnswerFile(mentorId(req), id, answerId));
  });

  router.post('/reviews/:id/feedback-upload-url', validate({ params: idParams, body: uploadUrlBody }), async (req, res) => {
    const { id } = req.params as IdParams;
    res.json(await mentor.createFeedbackUpload(mentorId(req), id, (req.body as UploadUrlBody).fileName));
  });

  router.post('/reviews/:id/complete', validate({ params: idParams, body: completeBody }), async (req, res) => {
    const { id } = req.params as IdParams;
    res.json(await mentor.complete(mentorId(req), id, req.body as CompleteBody));
  });

  router.get('/hours', async (req, res) => {
    res.json(await mentor.getHours(mentorId(req)));
  });

  router.post('/hours', validate({ body: hoursBody }), async (req, res) => {
    res.status(201).json(await mentor.logHours(mentorId(req), req.body as HoursBody));
  });

  return router;
}
