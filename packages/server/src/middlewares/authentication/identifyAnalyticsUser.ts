/**
 * Analytics-only caller identity for public routes such as /prediction.
 *
 * When a request carries a valid Auth0 JWT from an allowed org, this records the caller's
 * existing User.id on `req.analyticsUserId`, so the Langfuse trace can name who asked.
 * It never sets `req.user`, never creates users or orgs, and never rejects a request:
 * permissions, chat ownership and billing stay exactly as for an anonymous caller.
 */
import type { Request, Response, NextFunction } from 'express'
import { auth } from 'express-oauth2-jwt-bearer'
import type { DataSource } from 'typeorm'
import { ICommonObject, VERIFIED_USER_TRACKING_KEY } from 'flowise-components'
import { User } from '../../database/entities/User'

const jwtCheck = auth({
    authRequired: true,
    audience: process.env.AUTH0_AUDIENCE,
    issuerBaseURL: process.env.AUTH0_ISSUER_BASE_URL,
    tokenSigningAlg: process.env.AUTH0_TOKEN_SIGN_ALG ?? 'RS256'
})

const hasBearerJWT = (req: Request): boolean => {
    const header = req.headers.authorization
    if (!header?.startsWith('Bearer ')) return false
    return header.slice('Bearer '.length).split('.').length === 3
}

export const identifyAnalyticsUser = (getDataSource: () => DataSource) => (req: Request, res: Response, next: NextFunction) => {
    if (req.user || !hasBearerJWT(req)) return next()

    jwtCheck(req, res, async (err?: unknown) => {
        const payload = req.auth?.payload
        // The verified claims are only read here; leave nothing for later middleware to trust.
        delete req.auth
        try {
            const allowedOrgs = process.env.AUTH0_ORGANIZATION_ID?.split(',') ?? []
            if (!err && payload?.sub && typeof payload.org_id === 'string' && allowedOrgs.includes(payload.org_id)) {
                const user = await getDataSource()
                    .getRepository(User)
                    .findOne({ where: { auth0Id: payload.sub }, select: { id: true } })
                if (user) req.analyticsUserId = user.id
            }
        } catch {
            // Analytics only: a failed lookup leaves the caller anonymous.
        }
        next()
    })
}

/**
 * The trackingMetadata to run a flow with: a client-sent verified user key is dropped, and the
 * verified caller is set when there is one. Anything other than a plain object passes through as is.
 */
export const withVerifiedUser = (trackingMetadata: unknown, analyticsUserId: string | undefined): unknown => {
    const isObject = trackingMetadata != null && typeof trackingMetadata === 'object' && !Array.isArray(trackingMetadata)
    if (trackingMetadata != null && !isObject) return trackingMetadata
    const { [VERIFIED_USER_TRACKING_KEY]: _clientValue, ...rest } = (trackingMetadata ?? {}) as ICommonObject
    const out = analyticsUserId ? { ...rest, [VERIFIED_USER_TRACKING_KEY]: analyticsUserId } : rest
    return trackingMetadata == null && !analyticsUserId ? undefined : out
}
