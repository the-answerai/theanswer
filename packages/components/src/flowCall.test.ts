import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('./utils', () => ({ getEncryptionKey: async () => 'test-key' }))

import { FLOW_CALL_HEADER, getFlowCallHeaders, isValidFlowCall } from './flowCall'
import { checkDenyList, isOwnPredictionUrl } from './httpSecurity'

const FLOW = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const own = `http://flowise:4000/api/v1/prediction/${FLOW}`

describe('calls between chatflows of one workspace', () => {
    const env = process.env
    beforeEach(() => {
        process.env = {
            ...env,
            DOMAIN: 'http://flowise:4000',
            API_HOST: 'https://api.example.com',
            OWN_ADDRESSES: 'https://flowise.example.com, bad'
        }
    })
    afterEach(() => {
        process.env = env
        jest.useRealTimers()
    })

    it('accepts a signature only for the same chatflow and workspace', async () => {
        const header = (await getFlowCallHeaders(own, 'ws-1'))[FLOW_CALL_HEADER]
        expect(await isValidFlowCall(header, FLOW, 'ws-1')).toBe(true)
        expect(await isValidFlowCall(header, OTHER, 'ws-1')).toBe(false)
        expect(await isValidFlowCall(header, FLOW, 'ws-2')).toBe(false)
        expect(await isValidFlowCall(header, FLOW, undefined)).toBe(false)
    })

    it('refuses an old, altered or missing signature', async () => {
        jest.useFakeTimers()
        const header = (await getFlowCallHeaders(own, 'ws-1'))[FLOW_CALL_HEADER]
        const [issuedAt, signature] = header.split('.')
        expect(await isValidFlowCall(`${Number(issuedAt) + 1}.${signature}`, FLOW, 'ws-1')).toBe(false)
        for (const bad of [undefined, '', '1', `${issuedAt}.zz`, `${header}.x`, [header]]) {
            expect(await isValidFlowCall(bad, FLOW, 'ws-1')).toBe(false)
        }
        jest.advanceTimersByTime(61 * 1000)
        expect(await isValidFlowCall(header, FLOW, 'ws-1')).toBe(false)
    })

    it('never signs a call to an address that is not configured', async () => {
        expect(await getFlowCallHeaders(`https://evil.example/api/v1/prediction/${FLOW}`, 'ws-1')).toEqual({})
        expect(await getFlowCallHeaders(own, undefined)).toEqual({})
    })

    it('exempts only the prediction path of a configured address from the deny list', async () => {
        for (const origin of ['http://flowise:4000', 'https://api.example.com', 'https://flowise.example.com']) {
            expect(isOwnPredictionUrl(new URL(`${origin}/api/v1/prediction/${FLOW}`))).toBe(true)
        }
        for (const url of [
            'http://flowise:4000/api/v1/chatflows',
            `http://flowise:4001/api/v1/prediction/${FLOW}`,
            `http://flowise:4000/api/v1/prediction/${FLOW}/../../apikey`,
            `http://flowise:4000@169.254.169.254/api/v1/prediction/${FLOW}`,
            'http://169.254.169.254/latest/meta-data'
        ]) {
            expect(isOwnPredictionUrl(new URL(url))).toBe(false)
        }
        await expect(checkDenyList('http://169.254.169.254/latest/meta-data')).rejects.toThrow()
    })

    it('signs evaluation calls sent to APP_URL', async () => {
        const url = `https://app.example.com/api/v1/prediction/${FLOW}`
        expect(await getFlowCallHeaders(url, 'ws-1')).toEqual({})
        process.env.APP_URL = 'https://app.example.com'
        expect(await isValidFlowCall((await getFlowCallHeaders(url, 'ws-1'))[FLOW_CALL_HEADER], FLOW, 'ws-1')).toBe(true)
    })
})
