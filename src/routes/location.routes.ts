import { Router } from 'express';
import { locationController } from '../controllers/location.controller';
import { validate } from '../middlewares/validate.middleware';
import { asyncHandler } from '../utils';
import { citiesQuerySchema, districtsQuerySchema } from '../validators/location.validator';

const router = Router();

// Open endpoints (no token): reference data for address dropdowns.
router.get('/states', asyncHandler(locationController.getStates));
router.get('/districts', validate({ query: districtsQuerySchema }), asyncHandler(locationController.getDistricts));
router.get('/cities', validate({ query: citiesQuerySchema }), asyncHandler(locationController.getCities));

export default router;
