import express from 'express'
import internalPredictionsController from '../../controllers/internal-predictions'
import { stripClientVerifiedUser } from '../../middlewares/authentication/identifyAnalyticsUser'
const router = express.Router()

// CREATE
// AAI: only /prediction's identifyAnalyticsUser may write trackingMetadata.verified_user_id.
router.post(['/', '/:id'], stripClientVerifiedUser, internalPredictionsController.createInternalPrediction)

export default router
