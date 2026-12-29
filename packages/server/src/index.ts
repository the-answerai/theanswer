import { ExpressAdapter } from '@bull-board/express'
import cookieParser from 'cookie-parser'
import cors from 'cors'
import express, { Request, Response } from 'express'
import 'global-agent/bootstrap'
import http from 'http'
import path from 'path'
import { DataSource } from 'typeorm'
import { AbortControllerPool } from './AbortControllerPool'
import { CachePool } from './CachePool'
import { ChatFlow } from './database/entities/ChatFlow'
import { getDataSource } from './DataSource'
import { Organization } from './enterprise/database/entities/organization.entity'
import { Workspace } from './enterprise/database/entities/workspace.entity'
import { LoggedInUser } from './enterprise/Interface.Enterprise'
import { initializeJwtCookieMiddleware, verifyToken, verifyTokenForBullMQDashboard } from './enterprise/middleware/passport'
import { checkPermission } from './enterprise/rbac/PermissionCheck'
import { initAuthSecrets } from './enterprise/utils/authSecrets'
import { IdentityManager } from './IdentityManager'
import { MODE, Platform } from './Interface'
import { IMetricsProvider } from './Interface.Metrics'
import { OpenTelemetry } from './metrics/OpenTelemetry'
import { Prometheus } from './metrics/Prometheus'
import errorHandlerMiddleware from './middlewares/errors'
import { NodesPool } from './NodesPool'
import { QueueManager } from './queue/QueueManager'
import { ScheduleBeat } from './schedule/ScheduleBeat'
import { RedisEventSubscriber } from './queue/RedisEventSubscriber'
import { initWebhookListenerRegistry } from './services/webhook-listener'
import flowiseApiV1Router, { createAuth0Router, createAuthMeRouter } from './routes'
import { UsageCacheManager } from './UsageCacheManager'
import { getEncryptionKey, getNodeModulesPackagePath } from './utils'
import { API_KEY_BLACKLIST_URLS, WHITELIST_URLS } from './utils/constants'
import logger, { expressRequestLogger } from './utils/logger'
import { RateLimiterManager } from './utils/rateLimit'
import { SSEStreamer } from './utils/SSEStreamer'
import { Telemetry } from './utils/telemetry'
import { validateAPIKey } from './utils/validateKey'
import { initCronJobs } from './utils/cron'
import apikeyService from './services/apikey'
import { getCorsOptions, getIframeSecurityHeaders, sanitizeMiddleware, validateCorsConfig } from './utils/XSS'

import { createRedisStore } from './AppConfig'
import { aaiPostAuthMiddleware } from './middlewares/authentication/aaiPostAuthMiddleware'
import { verifyAAIToken } from './middlewares/authentication/verifyAAIToken'
import { populateWorkspaceData } from './middlewares/authentication/populateWorkspaceData'
import { User } from './database/entities/User'
import { initAAI } from './aai/repository'
import { requestContextMiddleware } from './aai/middleware'
declare global {
    namespace Express {
        interface User extends LoggedInUser {}
        interface Request {
            user?: LoggedInUser
        }
        namespace Multer {
            interface File {
                bucket: string
                key: string
                acl: string
                contentType: string
                contentDisposition: null
                storageClass: string
                serverSideEncryption: null
                metadata: any
                location: string
                etag: string
            }
        }
    }
}

// AAI
// passportConfig(passport)

export class App {
    app: express.Application
    nodesPool: NodesPool
    abortControllerPool: AbortControllerPool
    cachePool: CachePool
    telemetry: Telemetry
    rateLimiterManager: RateLimiterManager
    AppDataSource: DataSource = getDataSource()
    sseStreamer: SSEStreamer
    identityManager: IdentityManager
    metricsProvider: IMetricsProvider
    queueManager: QueueManager
    redisSubscriber: RedisEventSubscriber
    usageCacheManager: UsageCacheManager
    sessionStore: any

    constructor() {
        this.app = express()
    }

    async initDatabase() {
        // Initialize database
        try {
            await this.AppDataSource.initialize()
            logger.info('📦 [server]: Data Source initialized successfully')

            // Run Migrations Scripts
            await this.AppDataSource.runMigrations({ transaction: 'each' })
            logger.info('🔄 [server]: Database migrations completed successfully')

            // Initialize Identity Manager
            this.identityManager = await IdentityManager.getInstance()
            logger.info('🔐 [server]: Identity Manager initialized successfully')

            // Initialize nodes pool
            this.nodesPool = new NodesPool()
            await this.nodesPool.initialize()
            logger.info('🔧 [server]: Nodes pool initialized successfully')

            // Initialize abort controllers pool
            this.abortControllerPool = new AbortControllerPool()
            logger.info('⏹️ [server]: Abort controllers pool initialized successfully')

            // Initialize encryption key
            await getEncryptionKey()
            logger.info('🔑 [server]: Encryption key initialized successfully')

            // Initialize auth secrets (env → AWS Secrets Manager → filesystem)
            await initAuthSecrets()
            logger.info('🔐 [server]: Auth initialized successfully')

            // Initialize Rate Limit
            this.rateLimiterManager = RateLimiterManager.getInstance()
            await this.rateLimiterManager.initializeRateLimiters(await getDataSource().getRepository(ChatFlow).find())
            logger.info('🚦 [server]: Rate limiters initialized successfully')

            // Initialize cache pool
            this.cachePool = new CachePool()
            logger.info('💾 [server]: Cache pool initialized successfully')

            // Initialize usage cache manager
            this.usageCacheManager = await UsageCacheManager.getInstance()
            logger.info('📊 [server]: Usage cache manager initialized successfully')

            // Initialize telemetry
            this.telemetry = new Telemetry()
            logger.info('📈 [server]: Telemetry initialized successfully')

            // Initialize SSE Streamer
            this.sseStreamer = new SSEStreamer()
            this.sseStreamer.startHeartbeat()
            logger.info('🌊 [server]: SSE Streamer initialized successfully')

            // Init Queues
            if (process.env.MODE === MODE.QUEUE) {
                this.queueManager = QueueManager.getInstance()
                const serverAdapter = new ExpressAdapter()
                serverAdapter.setBasePath('/admin/queues')
                this.queueManager.setupAllQueues({
                    componentNodes: this.nodesPool.componentNodes,
                    telemetry: this.telemetry,
                    cachePool: this.cachePool,
                    appDataSource: this.AppDataSource,
                    abortControllerPool: this.abortControllerPool,
                    usageCacheManager: this.usageCacheManager,
                    identityManager: this.identityManager,
                    serverAdapter
                })
                logger.info('✅ [Queue]: All queues setup successfully')

                this.redisSubscriber = new RedisEventSubscriber(this.sseStreamer)
                await this.redisSubscriber.connect()
                this.redisSubscriber.startPeriodicCleanup()
                logger.info('🔗 [server]: Redis event subscriber connected successfully')
            }

            await initWebhookListenerRegistry(this.sseStreamer, this.redisSubscriber)
            logger.info('📡 [server]: Webhook listener registry initialized successfully')

            // Init ScheduleBeat (works in both queue and non-queue mode)
            await ScheduleBeat.getInstance().init()
            logger.info('⏰ [server]: ScheduleBeat initialized successfully')

            logger.info('🎉 [server]: All initialization steps completed successfully!')
        } catch (error) {
            logger.error('❌ [server]: Error during Data Source initialization:', error)
        }
    }

    async config() {
        // Initialize AAI overrides with DataSource for repository wrapping
        initAAI(this.AppDataSource)

        // Limit is needed to allow sending/receiving base64 encoded string
        const flowise_file_size_limit = process.env.FLOWISE_FILE_SIZE_LIMIT || '50mb'

        // Preserve raw bytes before JSON parsing for webhook HMAC signature verification
        const captureRawBody = (req: Request, _res: Response, buf: Buffer) => {
            ;(req as any).rawBody = buf
        }
        this.app.use(express.json({ limit: flowise_file_size_limit, verify: captureRawBody }))
        this.app.use(express.urlencoded({ limit: flowise_file_size_limit, extended: true, verify: captureRawBody }))

        // Enhanced trust proxy settings for load balancer
        let trustProxy: string | boolean | number | undefined = process.env.TRUST_PROXY
        if (typeof trustProxy === 'undefined' || trustProxy.trim() === '' || trustProxy === 'true') {
            // Default to trust all proxies
            trustProxy = true
        } else if (trustProxy === 'false') {
            // Disable trust proxy
            trustProxy = false
        } else if (!isNaN(Number(trustProxy))) {
            // Number: Trust specific number of proxies
            trustProxy = Number(trustProxy)
        }

        this.app.set('trust proxy', trustProxy)

        // Allow access from specified domains
        validateCorsConfig()
        this.app.use(cors(getCorsOptions()))

        // Passport Middleware
        let redisStore
        try {
            redisStore = createRedisStore()
        } catch (error) {
            logger.error('❌ [server]: Error during Redis Store initialization:', error)
        }

        const sessionConfig: any = {
            secret: process.env.SESSION_SECRET ?? 'theanswerai',
            resave: false,
            saveUninitialized: false,
            cookie: {
                secure: process.env.NODE_ENV === 'production',
                domain: '.theanswer.ai',
                maxAge: 60 * 60 * 1000 // 1 hour to match Google token expiry
            }
        }

        // Only use Redis store if it was successfully created
        if (redisStore) {
            sessionConfig.store = redisStore
        }

        // this.app.use(session(sessionConfig))
        // this.app.use(passport.initialize())
        // this.app.use(passport.session())
        // Parse cookies
        this.app.use(cookieParser() as any)

        // Allow embedding from specified domains.
        const iframeSecurityHeaders = getIframeSecurityHeaders()
        this.app.use((req, res, next) => {
            for (const [headerName, headerValue] of Object.entries(iframeSecurityHeaders)) {
                res.setHeader(headerName, headerValue)
            }
            next()
        })

        // Switch off the default 'X-Powered-By: Express' header
        this.app.disable('x-powered-by')

        // Add the expressRequestLogger middleware to log all requests
        this.app.use(expressRequestLogger)

        // Add the sanitizeMiddleware to guard against XSS
        this.app.use(sanitizeMiddleware)

        const denylistURLs = process.env.DENYLIST_URLS ? process.env.DENYLIST_URLS.split(',') : []
        const whitelistURLs = WHITELIST_URLS.filter((url) => !denylistURLs.includes(url))
        const URL_CASE_INSENSITIVE_REGEX: RegExp = /\/api\/v1\//i
        const URL_CASE_SENSITIVE_REGEX: RegExp = /\/api\/v1\//

        await initializeJwtCookieMiddleware(this.app, this.identityManager)

        this.app.use(async (req, res, next) => {
            // Helper to detect JWT tokens (three dot-separated base64 segments)
            const looksLikeJWT = (): boolean => {
                const authHeader = req.headers.authorization as string | undefined
                const token = authHeader?.startsWith('Bearer ') ? authHeader.split(' ')[1] : null
                return token ? token.split('.').length === 3 : false
            }

            // Helper for API key authentication (used as primary or fallback)
            const handleApiKeyAuth = async () => {
                // Some endpoints must never be reachable with an API key
                const isAPIKeyBlacklistedURLS = API_KEY_BLACKLIST_URLS.some((url) => req.path.startsWith(url))
                if (isAPIKeyBlacklistedURLS) {
                    return res.status(401).json({ error: 'Unauthorized Access' })
                }

                // Only check license validity for non-open-source platforms
                if (this.identityManager.getPlatformType() !== Platform.OPEN_SOURCE) {
                    if (!this.identityManager.isLicenseValid()) {
                        return res.status(401).json({ error: 'Unauthorized Access' })
                    }
                }

                const { isValid, apiKey } = await validateAPIKey(req)
                if (!isValid || !apiKey) {
                    return res.status(401).json({ error: 'Unauthorized Access' })
                }

                // Record usage (increment usageCount + set lastUsedAt) without blocking the request
                apikeyService.recordApiKeyUsage(apiKey.id).catch((error: unknown) => {
                    logger.error(`[server]: Failed to record API key usage: ${error instanceof Error ? error.message : error}`)
                })

                // Find workspace
                const workspace = await this.AppDataSource.getRepository(Workspace).findOne({
                    where: { id: apiKey.workspaceId }
                })
                if (!workspace) {
                    return res.status(401).json({ error: 'Unauthorized Access' })
                }

                // Find user associated with API key
                // A lookup with an empty id has no filter and would return the first user in the table
                if (!apiKey.userId) {
                    return res.status(401).json({ error: 'Unauthorized Access' })
                }
                const user = await this.AppDataSource.getRepository(User).findOne({
                    where: { id: apiKey.userId }
                })
                if (!user) {
                    return res.status(401).json({ error: 'Unauthorized Access' })
                }

                // Find organization
                const activeOrganizationId = workspace.organizationId as string
                const org = await this.AppDataSource.getRepository(Organization).findOne({
                    where: { id: activeOrganizationId }
                })
                if (!org) {
                    return res.status(401).json({ error: 'Unauthorized Access' })
                }
                const subscriptionId = org.subscriptionId as string
                const customerId = org.customerId as string
                const features = await this.identityManager.getFeaturesByPlan(subscriptionId)
                const productId = await this.identityManager.getProductIdFromSubscription(subscriptionId)

                // Populate workspace data for full context (like AAI token flow)
                const workspaceData = await populateWorkspaceData(this.AppDataSource, user, activeOrganizationId)

                // Set complete req.user matching AAI token flow
                // @ts-ignore
                req.user = {
                    // User identity (required for multi-tenancy)
                    id: user.id,
                    email: user.email,
                    name: user.name,
                    organizationId: activeOrganizationId,
                    // Permissions come from the key itself, never from the owner role
                    authMethod: 'apikey',
                    permissions: apiKey.permissions,
                    features,
                    // Organization context
                    activeOrganizationId: activeOrganizationId,
                    activeOrganizationSubscriptionId: subscriptionId,
                    activeOrganizationCustomerId: customerId,
                    activeOrganizationProductId: productId,
                    isOrganizationAdmin: false,
                    // Workspace context (from populateWorkspaceData)
                    activeWorkspaceId: workspace.id,
                    activeWorkspace: workspace.name,
                    roleId: workspaceData.roleId ?? '',
                    assignedWorkspaces: workspaceData.assignedWorkspaces || []
                }
                next()
            }

            // Step 1: Check if the req path contains /api/v1 regardless of case
            if (URL_CASE_INSENSITIVE_REGEX.test(req.path)) {
                // Step 2: Check if the req path is casesensitive
                if (URL_CASE_SENSITIVE_REGEX.test(req.path)) {
                    // Step 3: Check if the req path is in the whitelist
                    // Text to speech is open only for a public chatflow. Naming a credential directly needs a login
                    const isDirectTextToSpeech = req.path.startsWith('/api/v1/text-to-speech/generate') && !req.body?.chatflowId
                    // Anyone may submit a lead, but reading them needs a login (the controller checks the workspace)
                    const isLeadsRead = req.path.startsWith('/api/v1/leads') && req.method !== 'POST'
                    const isWhitelisted = !isDirectTextToSpeech && !isLeadsRead && whitelistURLs.some((url) => req.path.startsWith(url))
                    if (isWhitelisted) {
                        next()
                    } else if (req.headers['x-request-from'] === 'aai' || looksLikeJWT()) {
                        // AAI requests OR auto-detected JWT tokens: Auth0 RS256 JWT (primary) with enterprise HS256 fallback
                        // If JWT fails, fall through to API key validation
                        verifyAAIToken(this.AppDataSource)(req, res, (err?: any) => {
                            if (err || !req.user) {
                                // JWT verification failed - fall through to API key validation
                                handleApiKeyAuth()
                            } else {
                                next()
                            }
                        })
                    } else if (req.headers['x-request-from'] === 'internal') {
                        // Enterprise internal requests: HS256 passport
                        verifyToken(req, res, next)
                    } else {
                        handleApiKeyAuth()
                    }
                } else {
                    return res.status(401).json({ error: 'Unauthorized Access' })
                }
            } else {
                // If the req path does not contain /api/v1, then allow the request to pass through, example: /assets, /canvas
                next()
            }
        })

        // this is for SSO and must be after the JWT cookie middleware
        await this.identityManager.initializeSSO(this.app)

        // AAI Post-Auth Middleware - runs AFTER passport auth to enhance req.user with AAI data
        // This bridges enterprise passport auth with AAI business logic (Stripe, workspaces, chatflows)
        this.app.use(aaiPostAuthMiddleware(this.AppDataSource))

        // AAI Request Context Middleware - populates AsyncLocalStorage with workspace context
        // IMPORTANT: Must run AFTER aaiPostAuthMiddleware to access req.user.assignedWorkspaces
        this.app.use(requestContextMiddleware)

        if (process.env.ENABLE_METRICS === 'true') {
            switch (process.env.METRICS_PROVIDER) {
                // default to prometheus
                case 'prometheus':
                case undefined:
                    this.metricsProvider = new Prometheus(this.app)
                    break
                case 'open_telemetry':
                    this.metricsProvider = new OpenTelemetry(this.app)
                    break
                // add more cases for other metrics providers here
            }
            if (this.metricsProvider) {
                await this.metricsProvider.initializeCounters()
                logger.info(`📊 [server]: Metrics Provider [${this.metricsProvider.getName()}] has been initialized!`)
            } else {
                logger.error(
                    "❌ [server]: Metrics collection is enabled, but failed to initialize provider (valid values are 'prometheus' or 'open_telemetry'."
                )
            }
        }

        // AAI Auth Me route - provides enriched user data for session management
        // Must stay above the Flowise router, whose /auth/:type route would answer /auth/me
        this.app.use('/api/v1/auth', createAuthMeRouter(this.AppDataSource))

        this.app.use('/api/v1', flowiseApiV1Router)

        // Auth0 SSO routes - mounted separately since they need AppDataSource
        this.app.use('/api/v1/auth0', createAuth0Router(this.AppDataSource))

        // ----------------------------------------
        // Configure number of proxies in Host Environment
        // ----------------------------------------
        this.app.get('/api/v1/ip', (request, response) => {
            response.send({
                ip: request.ip,
                msg: 'Check returned IP address in the response. If it matches your current IP address ( which you can get by going to http://ip.nfriedly.com/ or https://api.ipify.org/ ), then the number of proxies is correct and the rate limiter should now work correctly. If not, increase the number of proxies by 1 and restart Cloud-Hosted Flowise until the IP address matches your own. Visit https://docs.flowiseai.com/configuration/rate-limit#cloud-hosted-rate-limit-setup-guide for more information.'
            })
        })

        if (process.env.MODE === MODE.QUEUE && process.env.ENABLE_BULLMQ_DASHBOARD === 'true' && !this.identityManager.isCloud()) {
            // Initialize admin queues rate limiter
            const id = 'bullmq_admin_dashboard'
            await this.rateLimiterManager.addRateLimiter(
                id,
                60,
                100,
                process.env.ADMIN_RATE_LIMIT_MESSAGE || 'Too many requests to admin dashboard, please try again later.'
            )

            const rateLimiter = this.rateLimiterManager.getRateLimiterById(id)
            this.app.use(
                '/admin/queues',
                rateLimiter,
                verifyTokenForBullMQDashboard,
                checkPermission('admin:queues'),
                this.queueManager.getBullBoardRouter()
            )
        }

        // ----------------------------------------
        // Redirect to staging.theanswer.ai
        // ----------------------------------------

        this.app.use((req: express.Request, res: express.Response) => {
            const path = req.url
            const currentDomain = req.get('host') || ''
            const encodedDomain = Buffer.from(currentDomain).toString('base64')
            const redirectURL = new URL(`${encodedDomain}${path}`, process.env.ANSWERAI_DOMAIN)
            // eslint-disable-next-line no-console
            console.log('Redirecting to', redirectURL.toString())
            res.redirect(301, redirectURL.toString())
        })

        // Error handling
        this.app.use(errorHandlerMiddleware)
    }

    async stopApp() {
        try {
            this.sseStreamer.stopHeartbeat()
            const removePromises: any[] = []
            removePromises.push(this.telemetry.flush())
            if (this.queueManager) {
                removePromises.push(this.redisSubscriber.disconnect())
            }
            await Promise.all(removePromises)
        } catch (e) {
            logger.error(`❌[server]: Flowise Server shut down error: ${e}`)
        }
    }
}

let serverApp: App | undefined

export async function start(): Promise<void> {
    serverApp = new App()

    const host = process.env.HOST
    const port = parseInt(process.env.PORT || '', 10) || 4000
    const server = http.createServer(serverApp.app)

    await serverApp.initDatabase()
    await serverApp.config()

    // Initialize cron jobs
    initCronJobs()

    server.listen(port, host, () => {
        logger.info(`⚡️ [server]: Flowise Server is listening at ${host ? 'http://' + host : ''}:${port}`)
    })
}

export function getInstance(): App | undefined {
    return serverApp
}
