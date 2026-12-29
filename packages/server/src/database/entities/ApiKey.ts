import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm'
import { IApiKeyMetadata } from '../../Interface'

@Entity('apikey')
export class ApiKey {
    @PrimaryColumn({ type: 'varchar', length: 20 })
    id: string

    @Column({ type: 'text' })
    apiKey: string

    @Column({ type: 'text' })
    apiSecret: string

    @Column({ type: 'text' })
    keyName: string

    @Column({ nullable: false, type: 'simple-json', default: '[]' })
    permissions: string[]

    @Column({ type: 'timestamp' })
    @CreateDateColumn()
    createdAt: Date

    @Column({ type: 'timestamp' })
    @UpdateDateColumn()
    updatedDate: Date

    @Column({ type: 'int', default: 0 })
    usageCount: number

    @Column({ type: 'uuid' })
    organizationId: string

    @Column({ type: 'uuid' })
    userId: string

    @Column({ nullable: true })
    lastUsedAt: Date

    @Column({ type: 'boolean', default: true })
    isActive: boolean

    @Column({ type: 'simple-json', nullable: true })
    metadata: IApiKeyMetadata

    @Column({ nullable: false, type: 'text' })
    workspaceId: string
}
