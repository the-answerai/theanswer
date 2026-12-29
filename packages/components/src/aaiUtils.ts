import { ICommonObject, INodeData } from './Interface'
import { mergeDataSourceOptions } from './sanitizeDataSourceOptions'

/**
 * Generates a secure, consistent namespace for AAI components
 * Used by AAIVectorStore and AAIRecordManager to ensure namespaces match
 * @param options The options object containing chatflowid and user information
 * @param namespace Optional custom namespace
 * @returns A formatted namespace string
 */
export function generateSecureNamespace(options: ICommonObject, baseNamespace: string = 'default'): string {
    const chatflowPrefix = `chatflow:${options.chatflowid}_`
    let orgPrefix = options.user?.organizationId ? `org:${options.user.organizationId}_` : ''
    if (options.organizationId) {
        orgPrefix = `org:${options.organizationId}_`
    }
    const namespace = `${orgPrefix}${chatflowPrefix}${baseNamespace}`
    return namespace
}

/**
 * Nodes that run on the shared platform credentials must only ever talk to the provider's own host.
 * A flow (or an override config) that points one of them somewhere else would hand the shared key to that host.
 */
export function rejectEndpointOverrides(nodeData: INodeData, inputNames: string[], nodeLabel: string): void {
    for (const name of inputNames) {
        const value = nodeData.inputs?.[name]
        if (typeof value === 'string' ? value.trim() : value) {
            throw new Error(
                `${nodeLabel} uses the shared platform key, so "${name}" can't be set. Remove it, or use the standard node with your own credential.`
            )
        }
    }
}

/** Connection options TypeORM or pg would read in preference to the host and credentials the node sets. */
const REDIRECTING_CONNECTION_KEYS = ['replication', 'connectionString', 'stream', 'driver', 'nativeDriver', 'user'] as const

/**
 * Merges user options under the shared platform database connection, refusing any option that could
 * redirect that connection (and its password) to another server or load local code.
 */
export function mergePlatformDataSourceOptions<T extends ICommonObject>(protectedOptions: T, userOptions: ICommonObject): T {
    for (const key of REDIRECTING_CONNECTION_KEYS) {
        if (userOptions && key in userOptions) {
            throw new Error(`Disallowed TypeORM DataSource option: ${key}`)
        }
    }
    return mergeDataSourceOptions(protectedOptions, userOptions)
}
