import express from 'express';
import { 
  getAdminStats,
  getAllAppointments,
  updateAppointmentStatus 
} from '../controller/adminController.js';
import { requireAdmin } from '../middleware/adminAuth.js';

const router = express.Router();

router.use(requireAdmin);

router.get('/stats', getAdminStats);
router.get('/appointments',getAllAppointments);
router.put('/appointments/status',updateAppointmentStatus);

export default router;