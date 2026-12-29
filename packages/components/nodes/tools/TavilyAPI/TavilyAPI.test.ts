import { afterEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('../../../src/utils', () => ({
    getBaseClasses: () => [],
    getCredentialData: async () => ({ tavilyApiKey: 'saved-key' }),
    getCredentialParam: (name: string, data: Record<string, string>) => data[name]
}))

const { nodeClass: Tavily } = require('./TavilyAPI')

describe('Tavily API', () => {
    const realFetch = global.fetch
    afterEach(() => {
        global.fetch = realFetch
    })

    it('searches with the saved key and answers with text', async () => {
        const fetchMock = jest.fn(async () => new Response(JSON.stringify({ query: 'q', results: [{ title: 'Found' }] }), { status: 200 }))
        global.fetch = fetchMock as any
        const tool = await new Tavily().init({ credential: 'c', inputs: { topic: 'general', searchDepth: 'basic', maxResults: 5 } }, '', {})
        const answer = await tool.call({ query: 'q' })
        expect(typeof answer).toBe('string')
        expect(answer).toContain('Found')
        expect((fetchMock.mock.calls[0] as any)[1].headers.Authorization).toBe('Bearer saved-key')
    })
})
