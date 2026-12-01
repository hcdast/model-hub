/*
 * 工作流集成测试
 * 测试完整的执行流程
 */
import { Test, TestingModule } from '@nestjs/testing';
import { MongooseModule } from '@nestjs/mongoose';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { WorkflowService } from '../workflow.service';
import { WorkflowExecutionService } from '../workflow-execution.service';
import { ExecutionGraphResolver } from '../execution-graph.resolver';
import { WorkflowPolicyService } from '../workflow-policy.service';
import { PortalApiKeyService } from '../../portal-auth/portal-api-key.service';
import { TaskService } from '../../task/task.service';
import { getQueueToken } from '@nestjs/bull';
import { Workflow, WorkflowSchema } from '../../database/schemas/workflow.schema';
import { WorkflowRun, WorkflowRunSchema } from '../../database/schemas/workflow-run.schema';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Connection, connect, Model } from 'mongoose';

describe('Workflow Integration Tests', () => {
  let mongoServer: MongoMemoryServer;
  let mongoConnection: Connection;
  let workflowService: WorkflowService;
  let executionService: WorkflowExecutionService;
  let workflowModel: Model<Workflow>;
  let runModel: Model<WorkflowRun>;

  let moduleRef: TestingModule;
  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri();

    mongoConnection = (await connect(uri)).connection;

    moduleRef = await Test.createTestingModule({
      imports: [
        EventEmitterModule.forRoot(),
        MongooseModule.forRootAsync({
          useFactory: () => ({ uri }),
        }),
        MongooseModule.forFeature([
          { name: Workflow.name, schema: WorkflowSchema },
          { name: WorkflowRun.name, schema: WorkflowRunSchema },
        ]),
      ],
      providers: [
        WorkflowService,
        WorkflowExecutionService,
        ExecutionGraphResolver,
        {
          provide: WorkflowPolicyService,
          useValue: {
            assertCanCreate: jest.fn(),
            assertNodesAllowed: jest.fn(),
            acquireRun: jest.fn().mockResolvedValue({
              timeoutSeconds: 300,
              acquired: false,
            }),
            releaseWorkflowSlot: jest.fn(),
            releaseRun: jest.fn(),
          },
        },
        {
          provide: getQueueToken('workflow-node'),
          useValue: {
            add: jest.fn(),
            getJobs: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: PortalApiKeyService,
          useValue: { ensureExecutionBillingKey: jest.fn() },
        },
        {
          provide: TaskService,
          useValue: { cancelTask: jest.fn() },
        },
      ],
    }).compile();

    workflowService = moduleRef.get<WorkflowService>(WorkflowService);
    executionService = moduleRef.get<WorkflowExecutionService>(WorkflowExecutionService);
    workflowModel = moduleRef.get<Model<Workflow>>(`${Workflow.name}Model`);
    runModel = moduleRef.get<Model<WorkflowRun>>(`${WorkflowRun.name}Model`);
  });

  afterAll(async () => {
    if (moduleRef) {
      await moduleRef.close();
    }
    if (mongoConnection) {
      await mongoConnection.close();
    }
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  afterEach(async () => {
    await workflowModel.deleteMany({});
    await runModel.deleteMany({});
  });

  it('persists editor fields and isolates paginated run history by workflow and owner', async () => {
    const definition = {
      name: 'editor roundtrip',
      nodes: [{ id: 'n', type: 'input' as const, position: { x: 1, y: 2 }, data: {
        textDocument: { blocks: [{ type: 'h2' as const, children: [{ text: 'saved', bold: true, color: '#112233' }] }] },
        messages: [{ role: 'user' as const, content: 'saved' }],
      } }],
      viewport: { x: 20, y: 30, zoom: 1.5 },
      edges: [{ id: 'e', source: { nodeId: 'n', port: 'output' }, target: { nodeId: 'later', port: 'input' }, label: 'saved label', branchId: 'branch' }],
    };
    const workflow = await workflowService.create(definition, 'owner-a');
    const reloaded = await workflowService.findById(workflow._id.toString(), 'owner-a');
    expect(reloaded?.nodes).toEqual(definition.nodes);
    expect(reloaded?.edges).toEqual(definition.edges);
    expect(reloaded?.viewport).toEqual(definition.viewport);
    await workflowService.update(workflow._id.toString(), { viewport: { x: 1, y: 2, zoom: 2 } }, 'owner-a');
    expect((await workflowService.findById(workflow._id.toString(), 'owner-a'))?.viewport?.zoom).toBe(2);
    for (const [runId, triggerId, status] of [['a1', 'owner-a', 'succeeded'], ['a2', 'owner-a', 'succeeded'], ['a3', 'owner-a', 'failed'], ['b1', 'owner-b', 'succeeded']]) {
      await runModel.create({ runId, triggerId, status, workflowId: workflow._id.toString(), workflowVersion: 0, parentTaskId: runId });
    }
    const first = await executionService.listWorkflowRuns(workflow._id.toString(), 'owner-a', { status: 'succeeded', pageSize: 1 });
    const second = await executionService.listWorkflowRuns(workflow._id.toString(), 'owner-a', { status: 'succeeded', pageSize: 1, page: 2 });
    expect(first.total).toBe(2);
    expect(first.items).toHaveLength(1);
    expect(first.items[0].triggerId).toBe('owner-a');
    expect(second.items[0].runId).not.toBe(first.items[0].runId);
    await expect(executionService.listWorkflowRuns(workflow._id.toString(), 'owner-b', {})).rejects.toThrow('Workflow not found');
  });

  it('returns compact owned workflow cards without changing full definitions or counts', async () => {
    const dto = { name: 'Large [workflow]', description: 'Saved workflow', nodes: [
      { id: 'a', type: 'input' as const, position: { x: 0, y: 0 }, data: { parameters: { prompt: 'large prompt'.repeat(20000) } } },
      { id: 'b', type: 'output' as const, position: { x: 1, y: 0 }, data: { label: 'Output' } },
    ], edges: [{ id: 'edge', source: { nodeId: 'a', port: 'output' }, target: { nodeId: 'b', port: 'input' } }] };
    const workflow = await workflowService.create(dto, 'owner-a');
    await workflowService.create(dto, 'owner-b');
    const full = await workflowService.list({ creatorId: 'owner-a' });
    const summary = await workflowService.list({ creatorId: 'owner-a', view: 'summary', keyword: '[workflow]' });
    expect(summary.total).toBe(1); expect(summary.items).toHaveLength(1);
    expect(summary.items[0].name).toBe(dto.name);
    expect(summary.items[0].nodes).toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(summary.items[0].edges).toEqual([{ id: 'edge' }]);
    expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThan(Buffer.byteLength(JSON.stringify(full)) / 20);
    expect((await workflowService.findById(String(workflow._id), 'owner-a'))?.nodes).toEqual(dto.nodes);
    expect(full.items[0].nodes).toEqual(dto.nodes);
  });

  it('loads run history metadata without bulk outputs and retains owned detail reads', async () => {
    const workflow = await workflowService.create({ name: 'History', nodes: [], edges: [] }, 'owner-a');
    const workflowId = String(workflow._id), large = 'saved output'.repeat(20000);
    const run = await runModel.create({ runId: 'large-run', workflowId, workflowVersion: 0, triggerId: 'owner-a', parentTaskId: 'task', status: 'succeeded',
      input: { text: large }, output: { text: large }, definitionSnapshot: workflow.toObject(), nodeStates: [{ nodeId: 'node', status: 'succeeded', input: { text: large }, output: { text: large }, retryCount: 0 }] });
    await runModel.create({ ...run.toObject(), _id: undefined, runId: 'foreign-run', triggerId: 'owner-b' });
    const full = await executionService.listWorkflowRuns(workflowId, 'owner-a', {});
    const summary = await executionService.listWorkflowRuns(workflowId, 'owner-a', { view: 'summary', status: 'succeeded', pageSize: 1 });
    expect(summary.total).toBe(1); expect(summary.items[0].runId).toBe('large-run');
    expect(summary.items[0].toObject()).not.toHaveProperty('input');
    expect(summary.items[0].toObject()).not.toHaveProperty('output');
    expect(JSON.stringify(summary)).not.toContain(large);
    expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThan(Buffer.byteLength(JSON.stringify(full)) / 100);
    expect((await executionService.getStatus('large-run', 'owner-a'))?.nodeStates[0].output).toEqual({ text: large });
    expect(await executionService.getStatus('large-run', 'owner-b')).toBeNull();
    await expect(executionService.listWorkflowRuns(workflowId, 'owner-b', { view: 'summary' })).rejects.toThrow('Workflow not found');
  });

  it('fails a missing upstream port instead of silently passing the whole object', async () => {
    const workflow = await workflowService.create({
      name: 'missing upstream port',
      nodes: [
        { id: 'a', type: 'input', position: { x: 0, y: 0 }, data: {} },
        { id: 'b', type: 'transform', position: { x: 1, y: 0 }, data: { transform: { expression: '$input.value' } } },
      ],
      edges: [{ id: 'e', source: { nodeId: 'a', port: 'missing' }, target: { nodeId: 'b', port: 'value' } }],
    }, 'owner-a');
    const started = await executionService.run(workflow._id.toString(), {}, 'owner-a');
    await executionService.onNodeComplete(started.runId, 'a', { different: 'not the requested port' });
    const run = await executionService.getStatus(started.runId, 'owner-a');
    expect(run?.status).toBe('failed');
    expect(run?.nodeStates.find((state) => state.nodeId === 'b')?.error?.code).toBe('NODE_INPUT_INVALID');
  });

  it('keeps cancellation terminal after late successful callbacks', async () => {
    const workflow = await workflowService.create({ name: 'terminal cancellation', nodes: [{ id: 'n', type: 'input', position: { x: 0, y: 0 }, data: {} }] }, 'owner-a');
    const started = await executionService.run(workflow._id.toString(), {}, 'owner-a');
    await executionService.cancel(started.runId, 'owner-a');
    await executionService.onNodeComplete(started.runId, 'n', { text: 'late result' });
    expect((await executionService.getStatus(started.runId, 'owner-a'))?.status).toBe('cancelled');
  });

  describe('完整工作流执行流程', () => {
    it('应成功创建、执行、查询和取消工作流', async () => {
      // 1. 创建工作流
      const workflow = await workflowService.create(
        {
          name: '集成测试工作流',
          nodes: [
            { id: 'input-1', type: 'input', position: { x: 0, y: 0 }, data: {} },
            { id: 'output-1', type: 'output', position: { x: 200, y: 0 }, data: {} },
          ],
          edges: [],
        },
        'test-client',
      );

      expect(workflow).toBeDefined();
      expect(workflow.name).toBe('集成测试工作流');
      expect(workflow.nodes).toHaveLength(2);

      // 2. 触发执行
      const runResult = await executionService.run(
        workflow._id.toString(),
        { test: 'input' },
        'test-client',
      );

      expect(runResult.runId).toBeDefined();
      expect(runResult.status).toBe('running');

      // 3. 查询执行状态
      const runStatus = await executionService.getStatus(
        runResult.runId,
        'test-client',
      );
      expect(runStatus).toBeDefined();
      expect(runStatus?.status).toBe('running');

      // 4. 取消执行
      await executionService.cancel(runResult.runId, 'test-client');

      const cancelledStatus = await executionService.getStatus(
        runResult.runId,
        'test-client',
      );
      expect(cancelledStatus?.status).toBe('cancelled');
    });

    it('应正确处理包含多节点的工作流', async () => {
      // 创建包含模型节点的工作流
      const workflow = await workflowService.create(
        {
          name: '多节点工作流',
          nodes: [
            { id: 'input-1', type: 'input', position: { x: 0, y: 0 }, data: {} },
            {
              id: 'model-1',
              type: 'model',
              position: { x: 200, y: 0 },
              data: { modelId: 'test-model' },
            },
            { id: 'output-1', type: 'output', position: { x: 400, y: 0 }, data: {} },
          ],
          edges: [
            {
              id: 'e1',
              source: { nodeId: 'input-1', port: 'output' },
              target: { nodeId: 'model-1', port: 'input' },
            },
            {
              id: 'e2',
              source: { nodeId: 'model-1', port: 'output' },
              target: { nodeId: 'output-1', port: 'input' },
            },
          ],
        },
        'test-client',
      );

      expect(workflow.nodes).toHaveLength(3);
      expect(workflow.edges).toHaveLength(2);
    });

    it('应支持工作流的更新和删除', async () => {
      // 创建工作流
      const workflow = await workflowService.create(
        {
          name: '待更新工作流',
          nodes: [{ id: 'node-1', type: 'input', position: { x: 0, y: 0 }, data: {} }],
          edges: [],
        },
        'test-client',
      );

      // 更新工作流
      const updated = await workflowService.update(
        workflow._id.toString(),
        {
          name: '已更新工作流',
          status: 'active',
        },
        'test-client',
      );

      expect(updated.name).toBe('已更新工作流');
      expect(updated.status).toBe('active');

      // 删除工作流
      await workflowService.delete(workflow._id.toString(), 'test-client');

      const deleted = await workflowService.findById(
        workflow._id.toString(),
        'test-client',
      );
      expect(deleted).toBeNull();
    });

    it('应支持分页查询工作流列表', async () => {
      // 创建多个工作流
      for (let i = 0; i < 5; i++) {
        await workflowService.create(
          {
            name: `工作流 ${i}`,
            nodes: [{ id: 'node-1', type: 'input', position: { x: 0, y: 0 }, data: {} }],
            edges: [],
          },
          'test-client',
        );
      }

      // 分页查询
      const result = await workflowService.list({
        page: 1,
        pageSize: 3,
        creatorId: 'test-client',
      });

      expect(result.items).toHaveLength(3);
      expect(result.total).toBe(5);
    });

    it('并发节点完成时不丢失其他节点终态', async () => {
      const workflow = await workflowService.create(
        {
          name: '并发完成工作流',
          nodes: [
            { id: 'node-a', type: 'input', position: { x: 0, y: 0 }, data: {} },
            { id: 'node-b', type: 'input', position: { x: 1, y: 0 }, data: {} },
          ],
          edges: [],
        },
        'test-client',
      );
      await runModel.create({
        runId: 'parallel-complete-run',
        workflowId: workflow._id.toString(),
        workflowVersion: workflow.__v ?? 0,
        triggerId: 'test-client',
        parentTaskId: 'workflow:parallel-complete-run',
        status: 'running',
        startedAt: new Date(),
        nodeStates: [
          { nodeId: 'node-a', status: 'running', retryCount: 0, attempt: 0 },
          { nodeId: 'node-b', status: 'running', retryCount: 0, attempt: 0 },
        ],
      });

      await Promise.all([
        executionService.onNodeComplete('parallel-complete-run', 'node-a', {
          value: 'a',
        }),
        executionService.onNodeComplete('parallel-complete-run', 'node-b', {
          value: 'b',
        }),
      ]);

      const run = await runModel.findOne({ runId: 'parallel-complete-run' });
      expect(run?.status).toBe('succeeded');
      expect(run?.nodeStates.map((state) => state.status)).toEqual([
        'succeeded',
        'succeeded',
      ]);
    });
  });
});
