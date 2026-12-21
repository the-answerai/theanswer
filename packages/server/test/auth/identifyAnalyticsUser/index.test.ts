/**
 * identifyAnalyticsUser: names the Auth0 caller of a public route for the Langfuse trace only.
 * It must never set req.user, create users, or reject a request.
 */
const mockJwtMiddleware = jest.fn()
jest.mock('express-oauth2-jwt-bearer', () => ({
    auth: () => mockJwtMiddleware
}))
jest.mock('flowise-components', () => ({ VERIFIED_USER_TRACKING_KEY: 'verified_user_id' }), { virtual: true })
jest.mock('../../../src/database/entities/User', () => ({ User: class User {} }))

import type { Request, Response } from 'express'
import { identifyAnalyticsUser, withVerifiedUser } from '../../../src/middlewares/authentication/identifyAnalyticsUser'

const JWT = 'aaa.bbb.ccc'
const findOne = jest.fn()
const dataSource = { getRepository: () => ({ findOne }) } as any

const verifiedAs = (payload: Record<string, unknown> | null) =>
    mockJwtMiddleware.mockImplementation((req: any, _res: unknown, next: (err?: unknown) => void) => {
        if (!payload) return next(new Error('invalid_token'))
        req.auth = { payload, token: JWT }
        next()
    })

const run = (req: Partial<Request>) =>
    new Promise<Partial<Request>>((resolve) => identifyAnalyticsUser(() => dataSource)(req as Request, {} as Response, () => resolve(req)))

beforeEach(() => {
    jest.clearAllMocks()
    process.env.AUTH0_ORGANIZATION_ID = 'org_ias,org_other'
})

describe('identifyAnalyticsUser', () => {
    it('sets analyticsUserId from an existing user, and never req.user or req.auth', async () => {
        verifiedAs({ sub: 'auth0|alice', org_id: 'org_ias' })
        findOne.mockResolvedValue({ id: 'user-alice' })
        const req = await run({ headers: { authorization: `Bearer ${JWT}` } })
        expect(req.analyticsUserId).toBe('user-alice')
        expect(req.user).toBeUndefined()
        expect(req.auth).toBeUndefined()
        expect(findOne).toHaveBeenCalledWith({ where: { auth0Id: 'auth0|alice' }, select: { id: true } })
    })

    it('stays anonymous when the Auth0 user has never been provisioned (creates nothing)', async () => {
        verifiedAs({ sub: 'auth0|new', org_id: 'org_ias' })
        findOne.mockResolvedValue(null)
        const req = await run({ headers: { authorization: `Bearer ${JWT}` } })
        expect(req.analyticsUserId).toBeUndefined()
    })

    it('stays anonymous for an invalid token instead of rejecting', async () => {
        verifiedAs(null)
        const req = await run({ headers: { authorization: `Bearer ${JWT}` } })
        expect(req.analyticsUserId).toBeUndefined()
        expect(findOne).not.toHaveBeenCalled()
    })

    it('stays anonymous for an org that is not allowed', async () => {
        verifiedAs({ sub: 'auth0|eve', org_id: 'org_elsewhere' })
        const req = await run({ headers: { authorization: `Bearer ${JWT}` } })
        expect(req.analyticsUserId).toBeUndefined()
        expect(findOne).not.toHaveBeenCalled()
    })

    it('stays anonymous when the user lookup fails', async () => {
        verifiedAs({ sub: 'auth0|alice', org_id: 'org_ias' })
        findOne.mockRejectedValue(new Error('db down'))
        const req = await run({ headers: { authorization: `Bearer ${JWT}` } })
        expect(req.analyticsUserId).toBeUndefined()
    })

    it('does not verify anything without a Bearer JWT (API keys and anonymous callers)', async () => {
        await run({ headers: {} })
        await run({ headers: { authorization: 'Bearer some-api-key' } })
        expect(mockJwtMiddleware).not.toHaveBeenCalled()
    })

    it('leaves an already authenticated request alone', async () => {
        const req = await run({ headers: { authorization: `Bearer ${JWT}` }, user: { id: 'u1' } as any })
        expect(mockJwtMiddleware).not.toHaveBeenCalled()
        expect(req.analyticsUserId).toBeUndefined()
    })
})

describe('withVerifiedUser', () => {
    it('sets the verified caller on an anonymous request', () => {
        expect(withVerifiedUser({ source: 'browser-sidekick' }, 'user-alice', undefined)).toEqual({
            source: 'browser-sidekick',
            verified_user_id: 'user-alice'
        })
        expect(withVerifiedUser(undefined, 'user-alice', undefined)).toEqual({ verified_user_id: 'user-alice' })
    })

    it('drops a client-sent verified_user_id so nobody can claim another user', () => {
        expect(withVerifiedUser({ source: 'x', verified_user_id: 'victim' }, undefined, undefined)).toEqual({ source: 'x' })
        expect(withVerifiedUser({ verified_user_id: 'victim' }, 'user-alice', undefined)).toEqual({ verified_user_id: 'user-alice' })
    })

    it('does not add the key when the request is authenticated (req.user names the trace)', () => {
        expect(withVerifiedUser({ verified_user_id: 'victim' }, 'user-alice', { id: 'u1' } as any)).toEqual({})
    })

    it('keeps metadata unchanged otherwise', () => {
        expect(withVerifiedUser(undefined, undefined, undefined)).toBeUndefined()
        expect(withVerifiedUser({ url: 'u' }, undefined, undefined)).toEqual({ url: 'u' })
    })
})
