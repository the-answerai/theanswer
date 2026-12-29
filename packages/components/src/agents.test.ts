import { z } from 'zod'
import { DynamicStructuredTool } from '@langchain/core/tools'
import { RunnableLambda } from '@langchain/core/runnables'
import { AgentExecutor } from './agents'

const func = jest.fn(async () => 'page body')
const getPage = () =>
    new DynamicStructuredTool({
        name: 'get_page',
        description: 'Read a page',
        schema: z.object({ pageId: z.string(), includeMarkup: z.boolean().optional() }),
        func
    })

// Calls get_page once with the given input, then answers with whatever the tool returned
const run = (toolInput: any, handleParsingErrors?: any) =>
    AgentExecutor.fromAgentAndTools({
        agent: RunnableLambda.from(async ({ steps }: any) =>
            steps.length
                ? { returnValues: { output: steps[0].observation }, log: '' }
                : [{ tool: 'get_page', toolInput, log: '', toolCallId: '1' }]
        ) as any,
        tools: [getPage()],
        handleParsingErrors
    }).invoke({ input: 'hi' })

describe('AgentExecutor tool input errors', () => {
    beforeEach(() => func.mockClear())

    it('runs the tool when the input matches the schema', async () => {
        const res = await run({ pageId: '1', includeMarkup: true })
        expect(res.output).toBe('page body')
    })

    it('returns the schema error to the model instead of ending the run', async () => {
        const res = await run({ pageId: '1', includeMarkup: 'yes' })
        expect(func).not.toHaveBeenCalled()
        expect(res.output).toMatch(/did not match expected schema/)
        expect(res.usedTools[0]).toMatchObject({ tool: 'get_page', error: expect.stringMatching(/did not match expected schema/) })
    })

    it('uses handleParsingErrors when it is set', async () => {
        const res = await run({ pageId: 1 }, 'fix the input')
        expect(res.output).toBe('fix the input')
    })
})
