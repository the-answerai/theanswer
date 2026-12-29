// Loaded by utils/index but not used here, and not loadable in Jest
jest.mock('jsdom', () => ({ JSDOM: class JSDOM {} }))
jest.mock('flowise-components', () => ({}))
jest.mock('./logger', () => ({ __esModule: true, default: {} }))

import { replaceInputsWithConfig } from '.'

const node = () => ({ id: 'customMCP_0', name: 'customMCP', label: 'Custom MCP', inputs: { mcpServerConfig: 'original' } } as any)
const allow = (name: string) => ({ 'Custom MCP': [{ label: name, name, type: 'string', enabled: true }] } as any)

const attacks: [string, any][] = [
    ['a string', 'changed'],
    ['a string with a FILE-STORAGE marker', 'changed FILE-STORAGE::'],
    ['an object', { command: 'changed' }],
    ['an array', ['changed']],
    ['an object keyed by node id', { customMCP_0: 'changed' }]
]

describe('replaceInputsWithConfig', () => {
    it.each(attacks)('ignores %s for a parameter that is not enabled', (_name, value) => {
        const result = replaceInputsWithConfig(node(), { mcpServerConfig: value }, {}, [])
        expect(result.inputs?.mcpServerConfig).toBe('original')
    })

    it.each(attacks)('applies %s for a parameter that is enabled', (_name, value) => {
        const result = replaceInputsWithConfig(node(), { mcpServerConfig: value }, allow('mcpServerConfig'), [])
        expect(result.inputs?.mcpServerConfig).not.toBe('original')
    })
})
