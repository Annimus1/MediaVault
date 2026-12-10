import { Router } from 'express';
import authMiddleware from '../../utils/AuthMiddleware.js';
import { getUserInfo } from '../../utils/tokens.js';
import { getAllMedia } from '../../db/mongo.js';
import { buildReport, parseReportQuery, ReportMedia } from '../../utils/reports.js';

const router = Router();

/**
 * GET /v1/reports
 * Aggregated completion statistics for the authenticated user.
 *
 * @route GET /v1/reports
 * @group Reports - Statistics for the user's media
 * @param {string} [year.query] - Four-digit year to report on.
 * @param {string} [from.query] - Inclusive start date (YYYY-MM-DD).
 * @param {string} [to.query] - Inclusive end date (YYYY-MM-DD).
 * @param {string} [mediaType.query] - Optional media type filter.
 * @returns {object} 200 - Aggregated report payload.
 * @returns {Error}  400 - Invalid query parameters.
 * @returns {Error}  401 - Missing or invalid token.
 * @returns {Error}  500 - Internal server error.
 */
router.get('/reports', authMiddleware, async (req, res) => {
  try {
    const secretKey = process.env.SECRET_KEY;
    if (!secretKey) {
      console.error('Secret key is not defined.');
      res.status(500).json({ message: 'Server configuration error.' });
      return;
    }

    const token = req.headers.authorization?.split(' ')[1];
    const payload = getUserInfo(token!, secretKey);
    if (!payload) {
      res.status(401).json({ message: 'Auth Token no valid' });
      return;
    }

    const params = parseReportQuery(req.query as Record<string, unknown>);
    const { results } = await getAllMedia(payload.user.id);
    const report = buildReport((results.data ?? []) as unknown as ReportMedia[], params);

    res.json(report);
  } catch (error) {
    if (error instanceof TypeError) {
      res.status(400).json({ message: error.message });
      return;
    }

    console.error('Error generating report:', error);
    res.status(500).json({ message: 'Unable to generate report.' });
  }
});

export default router;
