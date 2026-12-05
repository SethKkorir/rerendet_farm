// routes/locationRoutes.js — Global Location and Country Routes
import express from 'express';
import {
  getCountries,
  getCountryByCode,
  getSubdivisions,
  getKenyaLocations,
  searchKenyaLocationsHandler,
  getKenyaCountyDetailsHandler
} from '../controllers/locationController.js';

const router = express.Router();

router.get('/countries', getCountries);
router.get('/countries/:code', getCountryByCode);
router.get('/subdivisions/:code', getSubdivisions);
router.get('/kenya', getKenyaLocations);
router.get('/kenya/search', searchKenyaLocationsHandler);
router.get('/kenya/:county', getKenyaCountyDetailsHandler);

export default router;

