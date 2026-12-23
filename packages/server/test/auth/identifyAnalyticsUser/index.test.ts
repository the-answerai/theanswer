/**
 * identifyAnalyticsUser: records the verified Auth0 caller of /prediction in trackingMetadata, for analytics only.
 * It must never set req.user, create users or reject a request, and a client can never set the verified key.
 */
const mockJwtMiddleware = jest.fn()
jest.mock('express-oauth2-jwt-bearer', () => ({
    auth: () => mockJwtMiddleware
}))
jest.mock('../../../src/database/entities/User', () => ({ User: class User {}, UserStatus: { DELETED: 'deleted' } }))
jest.mock('../../../src/database/entities/Organization', () => ({ Organization: class Organization {} }))
jest.mock('../../../src/database/entities/ChatFlow', () => ({ ChatFlow: class ChatFlow {} }))
jest.mock('../../../src/enterprise/database/entities/workspace.entity', () => ({ Workspace: class Workspace {} }))

import type { Request, Response } from 'express'
import {
    identifyAnalyticsUser,
    stripClientVerifiedUser,
    withVerifiedUser
} from '../../../src/middlewares/authentication/identifyAnalyticsUser'

const JWT = 'aaa.bbb.ccc'
const repos: Record<string, jest.Mock> = { User: jest.fn(), Organization: jest.fn(), ChatFlow: jest.fn(), Workspace: jest.fn() }
const dataSource = { getRepository: (entity: { name: string }) => ({ findOne: repos[entity.name] }) } as any

const verifiedAs = (payload: Record<string, unknown> | null) =>
    mockJwtMiddleware.mockImplementation((req: any, _res: unknown, next: (err?: unknown) => void) => {
        if (!payload) return next(new Error('invalid_token'))
        req.auth = { payload, token: JWT }
        next()
    })

const inDb = ({ user = 'user-alice', status = 'active', org = 'org-row-ias', workspace = 'ws-1', flowOrg = 'org-row-ias' } = {}) => {
    repos.User.mockResolvedValue(user ? { id: user, status } : null)
    repos.Organization.mockResolvedValue(org ? { id: org } : null)
    repos.ChatFlow.mockResolvedValue({ id: 'flow-1', workspaceId: workspace || null })
    repos.Workspace.mockResolvedValue(flowOrg ? { id: workspace, organizationId: flowOrg } : null)
}

const run = (overrides: Partial<Request>) => {
    const req = { params: { id: 'flow-1' }, headers: { authorization: `Bearer ${JWT}` }, body: {}, ...overrides } as Request
    return new Promise<any>((resolve) => identifyAnalyticsUser(() => dataSource)(req, {} as Response, () => resolve(req)))
}

beforeEach(() => {
    jest.clearAllMocks()
    process.env.AUTH0_ORGANIZATION_ID = 'org_ias,org_other'
    verifiedAs({ sub: 'auth0|alice', email: 'alice@ias.test', org_id: 'org_ias' })
    inDb()
})

describe('identifyAnalyticsUser', () => {
    it('writes the existing User.id into trackingMetadata, keeps client keys, and never sets req.user or req.auth', async () => {
        const req = await run({ body: { trackingMetadata: { source: 'browser-sidekick' } } })
        expect(req.body.trackingMetadata).toEqual({ source: 'browser-sidekick', verified_user_id: 'user-alice' })
        expect(req.user).toBeUndefined()
        expect(req.auth).toBeUndefined()
        expect(repos.User).toHaveBeenCalledWith({ where: { auth0Id: 'auth0|alice' }, select: { id: true, status: true } })
        expect(repos.Workspace).toHaveBeenCalledWith({ where: { id: 'ws-1' }, select: { id: true, organizationId: true } })
        expect(repos.Organization).toHaveBeenCalledWith({ where: { auth0Id: 'org_ias' }, select: { id: true } })
    })

    it('drops a client-sent verified_user_id when there is no token', async () => {
        const req = await run({ headers: {}, body: { trackingMetadata: { verified_user_id: 'victim', url: 'x' } } })
        expect(req.body.trackingMetadata).toEqual({ url: 'x' })
        expect(mockJwtMiddleware).not.toHaveBeenCalled()
    })

    it('replaces a client-sent verified_user_id with the verified one', async () => {
        const req = await run({ body: { trackingMetadata: { verified_user_id: 'victim' } } })
        expect(req.body.trackingMetadata).toEqual({ verified_user_id: 'user-alice' })
    })

    it("stays anonymous when the chatflow's workspace belongs to another org", async () => {
        inDb({ flowOrg: 'org-row-someone-else' })
        const req = await run({ body: { trackingMetadata: { verified_user_id: 'victim' } } })
        expect(req.body.trackingMetadata).toEqual({})
    })

    it('stays anonymous when the user, org or chatflow is not in the database (creates nothing)', async () => {
        for (const missing of [{ user: '' }, { status: 'deleted' }, { org: '' }, { workspace: '' }, { flowOrg: '' }]) {
            inDb(missing)
            const req = await run({})
            expect(req.body.trackingMetadata).toBeUndefined()
        }
    })

    it('stays anonymous for an invalid token or an org that is not allowed, instead of rejecting', async () => {
        verifiedAs(null)
        expect((await run({})).body.trackingMetadata).toBeUndefined()
        verifiedAs({ sub: 'auth0|eve', email: 'eve@x.test', org_id: 'org_elsewhere' })
        expect((await run({})).body.trackingMetadata).toBeUndefined()
        verifiedAs({ sub: 'auth0|noemail', org_id: 'org_ias' })
        expect((await run({})).body.trackingMetadata).toBeUndefined()
        expect(repos.User).not.toHaveBeenCalled()
    })

    it('stays anonymous when a lookup throws', async () => {
        repos.User.mockRejectedValue(new Error('db down'))
        const req = await run({})
        expect(req.body.trackingMetadata).toBeUndefined()
    })

    it('does not verify when a session already set req.user, or there is no chatflow id or JWT', async () => {
        await run({ user: { id: 'session-user' } as any })
        await run({ params: {} as any })
        await run({ headers: { authorization: 'Bearer some-api-key' } })
        expect(mockJwtMiddleware).not.toHaveBeenCalled()
    })
})

describe('stripClientVerifiedUser', () => {
    it('drops a client-sent verified_user_id on internal-prediction and keeps everything else', () => {
        const req = { body: { question: 'hi', trackingMetadata: { verified_user_id: 'victim', url: 'x' } } } as Request
        const next = jest.fn()
        stripClientVerifiedUser(req, {} as Response, next)
        expect(req.body).toEqual({ question: 'hi', trackingMetadata: { url: 'x' } })
        expect(next).toHaveBeenCalled()
    })
})

describe('withVerifiedUser', () => {
    it('passes a non-object value through unchanged', () => {
        expect(withVerifiedUser('{"verified_user_id":"x"}', 'user-alice')).toBe('{"verified_user_id":"x"}')
        expect(withVerifiedUser(['a'], 'user-alice')).toEqual(['a'])
    })

    it('creates trackingMetadata only when there is a verified caller', () => {
        expect(withVerifiedUser(undefined, undefined)).toBeUndefined()
        expect(withVerifiedUser(undefined, 'user-alice')).toEqual({ verified_user_id: 'user-alice' })
    })

    it('does not touch the prototype for a __proto__ key from JSON', () => {
        const out = withVerifiedUser(JSON.parse('{"__proto__":{"verified_user_id":"victim"}}'), undefined) as any
        expect(Object.prototype.hasOwnProperty.call(out, 'verified_user_id')).toBe(false)
        expect(({} as any).verified_user_id).toBeUndefined()
    })
})
