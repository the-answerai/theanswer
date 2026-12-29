const mockGetApiKey = jest.fn()
const mockGetApiKeyById = jest.fn()
const mockIsValidFlowCall = jest.fn()

jest.mock('../services/apikey', () => ({
    __esModule: true,
    default: { getApiKey: mockGetApiKey, getApiKeyById: mockGetApiKeyById }
}))
jest.mock('flowise-components', () => ({ FLOW_CALL_HEADER: 'x-flow-call', isValidFlowCall: mockIsValidFlowCall }))
jest.mock('./apiKey', () => ({ compareKeys: (stored: string, supplied: string) => stored === supplied }))
jest.mock('../database/entities/ChatFlow', () => ({ ChatFlow: class ChatFlow {} }))
jest.mock('../database/entities/ApiKey', () => ({ ApiKey: class ApiKey {} }))

import { canRunExternalPrediction } from './validateKey'

const request = (key?: string) => ({ headers: key ? { authorization: `Bearer ${key}` } : {} } as any)
const flow = (fields: object) => ({ id: 'flow', workspaceId: 'ws-1', isPublic: false, ...fields } as any)
const key = (workspaceId: string) => ({ id: 'key-1', apiSecret: 'secret', workspaceId })

describe('canRunExternalPrediction', () => {
    beforeEach(() => {
        jest.resetAllMocks()
        delete process.env.ALLOW_PRIVATE_PREDICTIONS_WITHOUT_KEY
    })

    it('refuses a private chatflow with no bound key when no key is sent', async () => {
        expect(await canRunExternalPrediction(request(), flow({}))).toBe(false)
    })

    it('refuses a private chatflow when isPublic was never set', async () => {
        expect(await canRunExternalPrediction(request(), flow({ isPublic: null }))).toBe(false)
    })

    it('allows a private chatflow with a valid key of the same workspace', async () => {
        mockGetApiKey.mockResolvedValue(key('ws-1'))
        expect(await canRunExternalPrediction(request('secret'), flow({}))).toBe(true)
    })

    it('refuses a valid key of another workspace', async () => {
        mockGetApiKey.mockResolvedValue(key('ws-2'))
        expect(await canRunExternalPrediction(request('secret'), flow({}))).toBe(false)
    })

    it('refuses an unknown key', async () => {
        mockGetApiKey.mockResolvedValue(null)
        expect(await canRunExternalPrediction(request('nope'), flow({}))).toBe(false)
    })

    it('leaves a public chatflow with no bound key open', async () => {
        expect(await canRunExternalPrediction(request(), flow({ isPublic: true }))).toBe(true)
    })

    it('needs the bound key even when the chatflow is public', async () => {
        mockGetApiKeyById.mockResolvedValue(key('ws-1'))
        const bound = flow({ isPublic: true, apikeyid: 'key-1' })
        expect(await canRunExternalPrediction(request(), bound)).toBe(false)
        expect(await canRunExternalPrediction(request('secret'), bound)).toBe(true)
    })

    it('allows a private chatflow called by another chatflow of its workspace', async () => {
        mockIsValidFlowCall.mockResolvedValue(true)
        const req = { headers: { 'x-flow-call': 'signed' } } as any
        expect(await canRunExternalPrediction(req, flow({}))).toBe(true)
        expect(mockIsValidFlowCall).toHaveBeenCalledWith('signed', 'flow', 'ws-1')
        expect(await canRunExternalPrediction(req, flow({ apikeyid: 'key-1' }))).toBe(false)
    })

    it('can be opened again by the operator', async () => {
        process.env.ALLOW_PRIVATE_PREDICTIONS_WITHOUT_KEY = 'true'
        expect(await canRunExternalPrediction(request(), flow({}))).toBe(true)
    })
})
