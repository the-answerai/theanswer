import { Request } from 'express'
import { StatusCodes } from 'http-status-codes'
import { utilBuildChatflow } from '../../utils/buildChatflow'
import { ChatType, IUser } from '../../Interface'
import { InternalFlowiseError } from '../../errors/internalFlowiseError'
import { getErrorMessage } from '../../errors/utils'
import chatflowsService from '../chatflows'

const buildChatflow = async (req: Request, chatType?: ChatType) => {
    try {
        const { chatId, question: prompt, overrideConfig } = req.body
        const chatflowId = req.params.id
        const user = req.user

        // Validate overrideConfig.startState if present
        if (overrideConfig?.startState) {
            if (!Array.isArray(overrideConfig.startState)) {
                throw new InternalFlowiseError(
                    StatusCodes.BAD_REQUEST,
                    'Error: predictionsServices.buildChatflow - overrideConfig.startState must be an array'
                )
            }

            // Validate each item has key and value
            overrideConfig.startState.forEach((item: any, index: number) => {
                if (!item || typeof item !== 'object') {
                    throw new InternalFlowiseError(
                        StatusCodes.BAD_REQUEST,
                        `Error: predictionsServices.buildChatflow - startState[${index}] must be an object`
                    )
                }
                if (!item.key || item.value === undefined) {
                    throw new InternalFlowiseError(
                        StatusCodes.BAD_REQUEST,
                        `Error: predictionsServices.buildChatflow - startState[${index}] must have "key" and "value" properties`
                    )
                }
            })
        }

        // Ensure overrideConfig.sessionId is a valid UUID v4
        if (overrideConfig?.sessionId) {
            const sessionId = overrideConfig.sessionId
            const uuidV4Regex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
            if (!uuidV4Regex.test(sessionId)) {
                const crypto = require('crypto')
                const hash = crypto.createHash('sha256').update(sessionId.toString()).digest('hex')
                const consistentUuid = [
                    hash.slice(0, 8),
                    hash.slice(8, 12),
                    '4' + hash.slice(13, 16), // Ensure the version is '4'
                    ((parseInt(hash.slice(16, 18), 16) & 0x3f) | 0x80).toString(16) + hash.slice(18, 20), // Ensure the variant is '8', '9', 'a', or 'b'
                    hash.slice(20, 32)
                ].join('-')
                overrideConfig.sessionId = consistentUuid
                overrideConfig.vars.sessionId = overrideConfig?.sessionId
                req.body.overrideConfig = overrideConfig
            }
        }
        const dbResponse = await utilBuildChatflow(req, false, chatType)
        // After successful response, upsert the chat
        if (dbResponse.chatId) {
            await chatflowsService.upsertChat({
                id: chatId,
                user: user as IUser | undefined,
                prompt,
                chatflowId,
                chatflowChatId: dbResponse.chatId
            })
        }

        return dbResponse
    } catch (error) {
        // Re-throw InternalFlowiseError to preserve status code
        if (error instanceof InternalFlowiseError) {
            throw error
        }
        throw new InternalFlowiseError(
            StatusCodes.INTERNAL_SERVER_ERROR,
            `Error: predictionsServices.buildChatflow - ${getErrorMessage(error)}`
        )
    }
}

export default {
    buildChatflow
}
