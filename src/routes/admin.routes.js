import { Router } from "express";

import { requireAdmin, requireAuth } from "../middleware/auth.middleware.js";
import { adminOverviewService } from "../services/adminOverviewService.js";
import { asyncHandler } from "../utils/errors.js";

/*
=========================================================
ADMIN
=========================================================

GET /api/admin/overview — the numbers on the admin
dashboard. Admin account only.
=========================================================
*/

const router = Router();

router.use(requireAuth, requireAdmin);

router.get(
  "/overview",
  asyncHandler(async (req, res) => {
    const overview = await adminOverviewService.getOverview();
    res.json({ success: true, data: overview });
  })
);

export default router;
