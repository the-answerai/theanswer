import { Request } from 'express'
import { FLOW_CALL_HEADER, isValidFlowCall } from 'flowise-components'
import { ChatFlow } from '../database/entities/ChatFlow'
import { ApiKey } from '../database/entities/ApiKey'
import { compareKeys } from './apiKey'
import apikeyService from '../services/apikey'

/**
 * Validate flow API Key, this is needed because Prediction/Upsert API is public
 * @param {Request} req
 * @param {ChatFlow} chatflow
 */
export const validateFlowAPIKey = async (req: Request, chatflow: ChatFlow): Promise<boolean> => {
    const chatFlowApiKeyId = chatflow?.apikeyid
    if (!chatFlowApiKeyId) return true

    const authorizationHeader = (req.headers['Authorization'] as string) ?? (req.headers['authorization'] as string) ?? ''
    if (chatFlowApiKeyId && !authorizationHeader) return false

    const suppliedKey = authorizationHeader.split(`Bearer `).pop()
    if (!suppliedKey) return false

    try {
        const apiKey = await apikeyService.getApiKeyById(chatFlowApiKeyId)
        if (!apiKey) return false

        const apiKeyWorkSpaceId = apiKey.workspaceId
        if (!apiKeyWorkSpaceId) return false

        if (apiKeyWorkSpaceId !== chatflow.workspaceId) return false

        const apiSecret = apiKey.apiSecret
        if (!apiSecret || !compareKeys(apiSecret, suppliedKey)) return false

        return true
    } catch (error) {
        return false
    }
}

/**
 * Validate and Get API Key Information
 * @param {Request} req
 * @returns {Promise<{isValid: boolean, apiKey?: ApiKey}>}
 */
export const validateAPIKey = async (req: Request): Promise<{ isValid: boolean; apiKey?: ApiKey }> => {
    const authorizationHeader = (req.headers['Authorization'] as string) ?? (req.headers['authorization'] as string) ?? ''
    if (!authorizationHeader) return { isValid: false }

    const suppliedKey = authorizationHeader.split(`Bearer `).pop()
    if (!suppliedKey) return { isValid: false }

    try {
        const apiKey = await apikeyService.getApiKey(suppliedKey)
        if (!apiKey) return { isValid: false }

        const apiKeyWorkSpaceId = apiKey.workspaceId
        if (!apiKeyWorkSpaceId) return { isValid: false }

        const apiSecret = apiKey.apiSecret
        if (!apiSecret || !compareKeys(apiSecret, suppliedKey)) {
            return { isValid: false, apiKey }
        }

        return { isValid: true, apiKey }
    } catch (error) {
        return { isValid: false }
    }
}

/**
 * Decide if an external prediction may run.
 * A chatflow with a bound API key needs that key. A public chatflow with no bound key is open.
 * A private chatflow with no bound key needs any valid API key of its own workspace, or a call signed by another
 * chatflow of that workspace. Without this check it would answer anyone who knows its id. ALLOW_PRIVATE_PREDICTIONS_WITHOUT_KEY=true restores the open behavior.
 * @param {Request} req
 * @param {ChatFlow} chatflow
 */
export const canRunExternalPrediction = async (req: Request, chatflow: ChatFlow): Promise<boolean> => {
    if (chatflow.apikeyid) return validateFlowAPIKey(req, chatflow)
    if (chatflow.isPublic) return true
    if (process.env.ALLOW_PRIVATE_PREDICTIONS_WITHOUT_KEY === 'true') return true

    if (await isValidFlowCall(req.headers[FLOW_CALL_HEADER], chatflow.id, chatflow.workspaceId)) return true

    const { isValid, apiKey } = await validateAPIKey(req)
    return isValid && !!apiKey?.workspaceId && apiKey.workspaceId === chatflow.workspaceId
}
