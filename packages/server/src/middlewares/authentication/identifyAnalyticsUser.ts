/**
 * Analytics-only caller identity for the public /prediction route.
 *
 * The browser extension calls /prediction with an Auth0 JWT, but the route is public, so the
 * request runs anonymously. This middleware records who asked, for usage analytics only:
 *
 * - It always removes `verified_user_id` from the client's trackingMetadata, so a caller can't fake it.
 * - When the request carries a valid Auth0 JWT from an allowed org, that org owns the chatflow and the
 *   caller already has a User row, it writes that User.id back as `trackingMetadata.verified_user_id`.
 *   The flow's trace then carries it as `metadata.tracking_verified_user_id`.
 *
 * It never sets req.user, never creates users or orgs and never rejects a request, so permissions,
 * chat ownership and billing stay exactly as for an anonymous caller.
 *
 * Mount it after the multipart parser: multer turns `trackingMetadata[verified_user_id]` form fields
 * into a nested object, which this middleware has to see to remove.
 */
import type { Request, Response, NextFunction } from 'express'
import { auth } from 'express-oauth2-jwt-bearer'
import type { DataSource } from 'typeorm'
import { User, UserStatus } from '../../database/entities/User'
import { Organization } from '../../database/entities/Organization'
import { ChatFlow } from '../../database/entities/ChatFlow'
import { Workspace } from '../../enterprise/database/entities/workspace.entity'

export const VERIFIED_USER_TRACKING_KEY = 'verified_user_id'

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

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    value != null && typeof value === 'object' && !Array.isArray(value)

/**
 * The trackingMetadata to run the flow with: any client-sent verified key is dropped, and the
 * verified caller is added when there is one. A value that is not a plain object passes through
 * unchanged (it can't carry the key: Flowise reads a string's characters, not its JSON).
 */
export const withVerifiedUser = (trackingMetadata: unknown, verifiedUserId?: string): unknown => {
    if (trackingMetadata != null && !isPlainObject(trackingMetadata)) return trackingMetadata
    const { [VERIFIED_USER_TRACKING_KEY]: _clientValue, ...rest } = trackingMetadata ?? {}
    if (verifiedUserId) return { ...rest, [VERIFIED_USER_TRACKING_KEY]: verifiedUserId }
    return trackingMetadata == null ? undefined : rest
}

/**
 * The caller's User.id, or undefined unless the JWT's allowed org owns the chatflow and the user exists.
 * The chatflow's org comes from its workspace, as utilBuildChatflow resolves it: ChatFlow.organizationId
 * can be empty, and a chatflow editor can write it.
 */
const findVerifiedUserId = async (dataSource: DataSource, sub: string, auth0OrgId: string, chatflowId: string) => {
    const [org, chatflow, user] = await Promise.all([
        dataSource.getRepository(Organization).findOne({ where: { auth0Id: auth0OrgId }, select: { id: true } }),
        dataSource.getRepository(ChatFlow).findOne({ where: { id: chatflowId }, select: { id: true, workspaceId: true } }),
        dataSource.getRepository(User).findOne({ where: { auth0Id: sub }, select: { id: true, status: true } })
    ])
    if (!org || !chatflow?.workspaceId || !user || user.status === UserStatus.DELETED) return undefined
    const workspace = await dataSource
        .getRepository(Workspace)
        .findOne({ where: { id: chatflow.workspaceId }, select: { id: true, organizationId: true } })
    return workspace?.organizationId === org.id ? user.id : undefined
}

const setVerifiedUser = (req: Request, verifiedUserId?: string) => {
    if (!req.body) return
    const trackingMetadata = withVerifiedUser(req.body.trackingMetadata, verifiedUserId)
    if (trackingMetadata === undefined) delete req.body.trackingMetadata
    else req.body.trackingMetadata = trackingMetadata
}

/** For routes that run flows for a signed-in user (internal-prediction): only the server may write the verified key. */
export const stripClientVerifiedUser = (req: Request, _res: Response, next: NextFunction) => {
    setVerifiedUser(req)
    next()
}

export const identifyAnalyticsUser = (getDataSource: () => DataSource) => (req: Request, res: Response, next: NextFunction) => {
    const setTracking = (verifiedUserId?: string) => {
        setVerifiedUser(req, verifiedUserId)
        next()
    }

    // A logged-in session already names the caller on the trace; an anonymous caller has nothing to verify.
    const chatflowId = req.params.id
    if (req.user || !chatflowId || !hasBearerJWT(req)) return setTracking()

    jwtCheck(req, res, async (err?: unknown) => {
        const payload = req.auth?.payload
        // The verified claims are only read here; leave nothing for later middleware to trust.
        delete req.auth
        let verifiedUserId: string | undefined
        try {
            const allowedOrgs = process.env.AUTH0_ORGANIZATION_ID?.split(',') ?? []
            if (!err && payload?.sub && payload.email && typeof payload.org_id === 'string' && allowedOrgs.includes(payload.org_id)) {
                verifiedUserId = await findVerifiedUserId(getDataSource(), payload.sub, payload.org_id, chatflowId)
            }
        } catch {
            // Analytics only: a failed lookup leaves the caller anonymous.
        }
        setTracking(verifiedUserId)
    })
}
