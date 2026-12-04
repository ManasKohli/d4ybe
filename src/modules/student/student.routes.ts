import { Router, type Request } from 'express';
import { AppError } from '../../errors/app-error.js';
import { uploadUrlBody, type UploadUrlBody } from '../../lib/storage.js';
import { validate } from '../../middleware/validate.js';
import {
  idParams,
  progressBody,
  submissionBody,
  type IdParams,
  type ProgressBody,
  type SubmissionBody,
} from './student.schemas.js';
import type { StudentService } from './student.service.js';

function studentId(req: Request): string {
  if (!req.user) throw AppError.unauthorized();
  return req.user.id;
}

/** Mounted behind requireRole('student') in src/routes/index.ts. */
export function createStudentRouter(student: StudentService): Router {
  const router = Router();

  // Per-student data is never cached (section 11).
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/home', async (req, res) => {
    res.json(await student.getHome(studentId(req)));
  });

  router.post('/progress', validate({ body: progressBody }), async (req, res) => {
    res.json(await student.completeChapter(studentId(req), req.body as ProgressBody));
  });

  router.get('/assignments', async (req, res) => {
    res.json(await student.getAssignments(studentId(req)));
  });

  router.post('/assignments/:id/upload-url', validate({ params: idParams, body: uploadUrlBody }), async (req, res) => {
    const { id } = req.params as IdParams;
    res.json(await student.createUpload(studentId(req), id, (req.body as UploadUrlBody).fileName));
  });

  router.post('/assignments/:id/submissions', validate({ params: idParams, body: submissionBody }), async (req, res) => {
    const { id } = req.params as IdParams;
    res.status(201).json(await student.submit(studentId(req), id, req.body as SubmissionBody));
  });

  router.get('/sessions', async (req, res) => {
    res.json(await student.getSessions(studentId(req)));
  });

  router.get('/feedback', async (req, res) => {
    res.json(await student.getFeedbackList(studentId(req)));
  });

  router.get('/feedback/:id', validate({ params: idParams }), async (req, res) => {
    const { id } = req.params as IdParams;
    res.json(await student.getFeedback(studentId(req), id));
  });

  router.get('/reviews/:id/feedback-file', validate({ params: idParams }), async (req, res) => {
    const { id } = req.params as IdParams;
    res.json(await student.getFeedbackFile(studentId(req), id));
  });

  // The same for every student, so the browser may keep it for an hour.
  router.get('/schools', async (_req, res) => {
    const body = await student.getSchools();
    res.set('Cache-Control', 'private, max-age=3600').json(body);
  });

  return router;
}
