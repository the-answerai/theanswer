import { createHmac, timingSafeEqual } from 'crypto'
import { getEncryptionKey } from './utils'
import { isOwnPredictionUrl } from './httpSecurity'

/**
 * A chatflow can call another chatflow of its own workspace through the prediction API. The call carries a
 * short-lived signature, so a private chatflow can tell its own workspace's flows from anyone else.
 */
export const FLOW_CALL_HEADER = 'x-flow-call'
const MAX_AGE_MS = 60 * 1000

const sign = async (issuedAt: string, targetFlowId: string, workspaceId: string): Promise<string> =>
    createHmac('sha256', `flow-call:${await getEncryptionKey()}`)
        .update(JSON.stringify([issuedAt, targetFlowId, workspaceId]))
        .digest('hex')

/**
 * Headers for calling a prediction URL from a chatflow that runs in workspaceId. Only this deployment's own
 * configured addresses get a signature: the URL can come from the Host header of the request.
 */
export const getFlowCallHeaders = async (predictionUrl: string, workspaceId?: string): Promise<Record<string, string>> => {
    const url = new URL(predictionUrl)
    if (!workspaceId || !isOwnPredictionUrl(url)) return {}
    const targetFlowId = url.pathname.split('/').pop() as string
    const issuedAt = Date.now().toString()
    return { [FLOW_CALL_HEADER]: `${issuedAt}.${await sign(issuedAt, targetFlowId, workspaceId)}` }
}

/** True when the header was signed for this chatflow by a chatflow of the same workspace, in the last minute */
export const isValidFlowCall = async (header: unknown, targetFlowId: string, workspaceId?: string): Promise<boolean> => {
    if (typeof header !== 'string' || !targetFlowId || !workspaceId) return false
    const [issuedAt, signature, ...rest] = header.split('.')
    if (rest.length || !/^\d+$/.test(issuedAt) || !/^[0-9a-f]{64}$/.test(signature ?? '')) return false
    if (Math.abs(Date.now() - Number(issuedAt)) > MAX_AGE_MS) return false
    const expected = await sign(issuedAt, targetFlowId, workspaceId)
    return timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(expected, 'hex'))
}
