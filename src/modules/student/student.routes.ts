import { Router } from 'express';
import { AppError } from '../../errors/app-error.js';
import { validate } from '../../middleware/validate.js';
import { progressBody, type ProgressBody } from './student.schemas.js';
import type { StudentService } from './student.service.js';

/** Mounted behind requireRole('student') in src/routes/index.ts. */
export function createStudentRouter(student: StudentService): Router {
  const router = Router();

  router.post('/progress', validate({ body: progressBody }), async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    res.set('Cache-Control', 'no-store').json(await student.completeChapter(req.user.id, req.body as ProgressBody));
  });

  return router;
}
