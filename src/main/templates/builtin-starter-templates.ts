import type {
  FieldDefinition,
  SelectColor,
  SelectOptionDefinition
} from '@shared/catalog/catalog-types'
import type { StarterTemplateManifest } from '@shared/templates/starter-template-types'

type SelectEntry = readonly [key: string, label: string, color: SelectColor]

function selectOptions(entries: readonly SelectEntry[]): SelectOptionDefinition[] {
  return entries.map(([key, label, color]) => ({ key, label, color }))
}

function singleSelect(...entries: SelectEntry[]): FieldDefinition {
  return {
    type: 'single_select',
    config: { options: selectOptions(entries) },
    nullable: true,
    defaultValue: null
  } as FieldDefinition
}

function multiSelect(...entries: SelectEntry[]): FieldDefinition {
  return {
    type: 'multi_select',
    config: { options: selectOptions(entries) },
    nullable: true,
    defaultValue: null
  } as FieldDefinition
}

function requiredText(): FieldDefinition {
  return {
    type: 'short_text',
    config: {},
    nullable: false,
    defaultValue: null
  }
}

/**
 * Declarative production-grade starter templates. Every manifest is pure data validated offline;
 * new templates only need a new entry here without schema migrations or code execution.
 */
export const BUILTIN_STARTER_TEMPLATES: readonly StarterTemplateManifest[] = [
  {
    manifestVersion: 1,
    id: 'crm-pipeline',
    name: 'CRM 客户与商机管理',
    category: 'crm',
    version: '1.0.0',
    description:
      '覆盖客户公司、联系人、销售商机、跟进记录与合同回款的完整商业闭环：7 组以上跨表关联、看板与日历视图，并附带可直接演练的当月示例数据。',
    relationChain: ['客户公司', '联系人', '销售商机', '跟进记录', '合同与回款'],
    tables: [
      {
        key: 'customers',
        displayName: '客户公司',
        fields: [
          {
            key: 'customerName',
            displayName: '客户名称',
            fieldType: 'short_text',
            unique: true,
            definition: requiredText()
          },
          { key: 'industry', displayName: '行业', fieldType: 'short_text' },
          { key: 'companySize', displayName: '公司规模', fieldType: 'short_text' },
          {
            key: 'customerTier',
            displayName: '客户等级',
            fieldType: 'single_select',
            definition: singleSelect(
              ['ka', 'KA大客户', 'red'],
              ['key', '重点客户', 'orange'],
              ['standard', '普通客户', 'blue'],
              ['lead', '线索', 'gray']
            )
          },
          { key: 'annualRevenue', displayName: '年营收(万元)', fieldType: 'decimal' },
          { key: 'city', displayName: '所在城市', fieldType: 'short_text' },
          {
            key: 'customerStatus',
            displayName: '客户状态',
            fieldType: 'single_select',
            definition: singleSelect(
              ['lead_pool', '线索池', 'gray'],
              ['negotiating', '洽谈中', 'amber'],
              ['cooperating', '合作中', 'green'],
              ['churned', '已流失', 'red']
            )
          },
          { key: 'website', displayName: '官网', fieldType: 'url' },
          { key: 'notes', displayName: '备注', fieldType: 'long_text' }
        ],
        views: [
          {
            displayName: '客户状态看板',
            isDefault: true,
            viewType: 'kanban',
            kanban: {
              groupFieldKey: 'customerStatus',
              cardFieldKeys: ['industry', 'customerTier', 'annualRevenue']
            }
          },
          {
            displayName: '重点大客户',
            viewType: 'grid',
            filter: {
              kind: 'or',
              children: [
                {
                  kind: 'predicate',
                  fieldKey: 'customerTier',
                  operator: 'EQ',
                  value: { type: 'STRING', value: 'ka' }
                },
                {
                  kind: 'predicate',
                  fieldKey: 'customerTier',
                  operator: 'EQ',
                  value: { type: 'STRING', value: 'key' }
                }
              ]
            },
            sorts: [{ fieldKey: 'annualRevenue', direction: 'DESC' }],
            frozenColumns: 1,
            columnSummaries: { annualRevenue: 'sum' }
          }
        ],
        sampleRecords: [
          {
            key: 'cust-acme',
            fields: {
              customerName: '星河科技',
              industry: '企业服务',
              companySize: '200-500人',
              customerTier: 'ka',
              annualRevenue: 8600,
              city: '上海',
              customerStatus: 'cooperating',
              website: 'https://xinghe.example.com',
              notes: '重点推进 CRM 升级与数据中台二期，决策链清晰。'
            }
          },
          {
            key: 'cust-cloud',
            fields: {
              customerName: '云帆制造',
              industry: '智能制造',
              companySize: '1000人以上',
              customerTier: 'key',
              annualRevenue: 15200,
              city: '苏州',
              customerStatus: 'cooperating',
              website: 'https://yunfan.example.com',
              notes: 'MES 排产项目已签约，后续可扩展设备巡检场景。'
            }
          },
          {
            key: 'cust-green',
            fields: {
              customerName: '青禾零售',
              industry: '新零售',
              companySize: '50-200人',
              customerTier: 'standard',
              annualRevenue: 3200,
              city: '杭州',
              customerStatus: 'negotiating',
              website: 'https://qinghe.example.com',
              notes: '关注门店补货与会员复购，预算待年度规划确认。'
            }
          },
          {
            key: 'cust-pulse',
            fields: {
              customerName: '脉动医疗',
              industry: '医疗健康',
              companySize: '50人以下',
              customerTier: 'lead',
              annualRevenue: 980,
              city: '北京',
              customerStatus: 'lead_pool',
              website: 'https://maidong.example.com',
              notes: '线上咨询留资，待完成首次需求沟通。'
            }
          }
        ]
      },
      {
        key: 'contacts',
        displayName: '联系人',
        fields: [
          {
            key: 'fullName',
            displayName: '姓名',
            fieldType: 'short_text',
            definition: requiredText()
          },
          {
            key: 'customer',
            displayName: '所属客户',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'customers',
              labelFieldKey: 'customerName',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          { key: 'jobTitle', displayName: '职位', fieldType: 'short_text' },
          {
            key: 'decisionRole',
            displayName: '决策角色',
            fieldType: 'single_select',
            definition: singleSelect(
              ['decision_maker', '决策人', 'red'],
              ['influencer', '影响者', 'orange'],
              ['executor', '执行对接', 'blue'],
              ['finance_legal', '财务法务', 'purple']
            )
          },
          { key: 'email', displayName: '邮箱', fieldType: 'email' },
          { key: 'phone', displayName: '手机', fieldType: 'short_text' },
          {
            key: 'isPrimary',
            displayName: '是否主联系人',
            fieldType: 'boolean',
            definition: { type: 'boolean', config: {}, nullable: true, defaultValue: false }
          },
          {
            key: 'contactPreference',
            displayName: '联系偏好',
            fieldType: 'multi_select',
            definition: multiSelect(
              ['wechat', '微信', 'green'],
              ['phone_call', '电话', 'blue'],
              ['email_pref', '邮件', 'cyan'],
              ['onsite', '上门拜访', 'purple']
            )
          }
        ],
        views: [
          {
            displayName: '全部联系人',
            isDefault: true,
            viewType: 'grid',
            sorts: [{ fieldKey: 'fullName', direction: 'ASC' }]
          },
          {
            displayName: '关键决策人',
            viewType: 'grid',
            filter: {
              kind: 'or',
              children: [
                {
                  kind: 'predicate',
                  fieldKey: 'decisionRole',
                  operator: 'EQ',
                  value: { type: 'STRING', value: 'decision_maker' }
                },
                {
                  kind: 'predicate',
                  fieldKey: 'decisionRole',
                  operator: 'EQ',
                  value: { type: 'STRING', value: 'influencer' }
                }
              ]
            }
          }
        ],
        sampleRecords: [
          {
            key: 'contact-zhang',
            fields: {
              fullName: '张伟',
              customer: 'cust-acme',
              jobTitle: 'CTO',
              decisionRole: 'decision_maker',
              email: 'zhangwei@xinghe.example.com',
              phone: '13800001001',
              isPrimary: true,
              contactPreference: ['wechat', 'phone_call']
            }
          },
          {
            key: 'contact-li',
            fields: {
              fullName: '李娜',
              customer: 'cust-acme',
              jobTitle: '采购总监',
              decisionRole: 'influencer',
              email: 'lina@xinghe.example.com',
              phone: '13800001002',
              isPrimary: false,
              contactPreference: ['email_pref']
            }
          },
          {
            key: 'contact-wang',
            fields: {
              fullName: '王强',
              customer: 'cust-cloud',
              jobTitle: '信息化负责人',
              decisionRole: 'decision_maker',
              email: 'wangqiang@yunfan.example.com',
              phone: '13800001003',
              isPrimary: true,
              contactPreference: ['onsite', 'wechat']
            }
          },
          {
            key: 'contact-zhao',
            fields: {
              fullName: '赵敏',
              customer: 'cust-green',
              jobTitle: '运营经理',
              decisionRole: 'executor',
              email: 'zhaomin@qinghe.example.com',
              phone: '13800001004',
              isPrimary: true,
              contactPreference: ['wechat']
            }
          },
          {
            key: 'contact-chen',
            fields: {
              fullName: '陈晨',
              customer: 'cust-pulse',
              jobTitle: '创始人',
              decisionRole: 'decision_maker',
              email: 'chenchen@maidong.example.com',
              phone: '13800001005',
              isPrimary: true,
              contactPreference: ['phone_call']
            }
          }
        ]
      },
      {
        key: 'opportunities',
        displayName: '销售商机',
        fields: [
          {
            key: 'opportunityName',
            displayName: '商机名称',
            fieldType: 'short_text',
            definition: requiredText()
          },
          {
            key: 'customer',
            displayName: '关联客户',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'customers',
              labelFieldKey: 'customerName',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          {
            key: 'primaryContact',
            displayName: '主联系人',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'contacts',
              labelFieldKey: 'fullName',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          {
            key: 'stage',
            displayName: '销售阶段',
            fieldType: 'single_select',
            definition: singleSelect(
              ['initial', '初步接触', 'gray'],
              ['discovery', '需求调研', 'blue'],
              ['proposal', '方案报价', 'cyan'],
              ['negotiation', '商务谈判', 'amber'],
              ['won', '赢单', 'green'],
              ['lost', '输单', 'red']
            )
          },
          { key: 'expectedAmount', displayName: '预计金额(万元)', fieldType: 'decimal' },
          { key: 'winProbability', displayName: '赢单概率(%)', fieldType: 'integer' },
          { key: 'expectedCloseDate', displayName: '预计成交日期', fieldType: 'date' },
          {
            key: 'competitors',
            displayName: '竞争对手',
            fieldType: 'multi_select',
            definition: multiSelect(
              ['none', '暂无', 'gray'],
              ['competitor_a', '竞品A', 'orange'],
              ['competitor_b', '竞品B', 'purple'],
              ['inhouse', '客户自研', 'blue']
            )
          },
          { key: 'stageReview', displayName: '阶段复盘', fieldType: 'long_text' }
        ],
        views: [
          {
            displayName: '商机漏斗',
            isDefault: true,
            viewType: 'kanban',
            kanban: {
              groupFieldKey: 'stage',
              cardFieldKeys: ['customer', 'expectedAmount', 'expectedCloseDate']
            }
          },
          {
            displayName: '成交排期',
            viewType: 'calendar',
            calendar: { dateFieldKey: 'expectedCloseDate', colorFieldKey: 'stage' }
          },
          {
            displayName: '商机台账',
            viewType: 'grid',
            sorts: [{ fieldKey: 'expectedCloseDate', direction: 'ASC' }],
            frozenColumns: 1,
            columnSummaries: { expectedAmount: 'sum', winProbability: 'avg' }
          }
        ],
        sampleRecords: [
          {
            key: 'opp-acme-crm',
            fields: {
              opportunityName: '星河科技 CRM 升级',
              customer: 'cust-acme',
              primaryContact: 'contact-zhang',
              stage: 'negotiation',
              expectedAmount: 128,
              winProbability: 70,
              expectedCloseDate: '$today+10d',
              competitors: ['competitor_a', 'competitor_b'],
              stageReview: '已完成两轮方案评审，商务条款进入最后确认阶段。'
            }
          },
          {
            key: 'opp-acme-data',
            fields: {
              opportunityName: '星河科技 数据中台',
              customer: 'cust-acme',
              primaryContact: 'contact-li',
              stage: 'proposal',
              expectedAmount: 260,
              winProbability: 55,
              expectedCloseDate: '$today+18d',
              competitors: ['competitor_a'],
              stageReview: '客户关注数据口径统一与实施周期，待补充报价明细。'
            }
          },
          {
            key: 'opp-cloud-mes',
            fields: {
              opportunityName: '云帆制造 MES 排产',
              customer: 'cust-cloud',
              primaryContact: 'contact-wang',
              stage: 'won',
              expectedAmount: 320,
              winProbability: 100,
              expectedCloseDate: '$today-5d',
              competitors: ['none'],
              stageReview: '一期已签约并进入交付，后续可扩展设备巡检。'
            }
          },
          {
            key: 'opp-green-wms',
            fields: {
              opportunityName: '青禾零售 门店补货系统',
              customer: 'cust-green',
              primaryContact: 'contact-zhao',
              stage: 'discovery',
              expectedAmount: 86,
              winProbability: 35,
              expectedCloseDate: '$today+25d',
              competitors: ['inhouse'],
              stageReview: '正在梳理门店补货规则与会员数据接口。'
            }
          },
          {
            key: 'opp-pulse-portal',
            fields: {
              opportunityName: '脉动医疗 在线预约门户',
              customer: 'cust-pulse',
              primaryContact: 'contact-chen',
              stage: 'initial',
              expectedAmount: 42,
              winProbability: 20,
              expectedCloseDate: '$today+2d',
              competitors: ['competitor_b'],
              stageReview: '首次接触，待确认预算与合规要求。'
            }
          }
        ]
      },
      {
        key: 'followUps',
        displayName: '跟进记录',
        fields: [
          {
            key: 'title',
            displayName: '记录标题',
            fieldType: 'short_text',
            definition: requiredText()
          },
          {
            key: 'recordType',
            displayName: '记录类型',
            fieldType: 'single_select',
            definition: singleSelect(
              ['call', '电话沟通', 'blue'],
              ['demo', '需求演示', 'cyan'],
              ['review', '方案评审', 'purple'],
              ['negotiation', '商务推进', 'amber'],
              ['followup', '售后回访', 'green']
            )
          },
          {
            key: 'customer',
            displayName: '关联客户',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'customers',
              labelFieldKey: 'customerName',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          {
            key: 'contact',
            displayName: '关联联系人',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'contacts',
              labelFieldKey: 'fullName',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          {
            key: 'opportunity',
            displayName: '关联商机',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'opportunities',
              labelFieldKey: 'opportunityName',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          { key: 'followUpAt', displayName: '跟进时间', fieldType: 'datetime' },
          {
            key: 'status',
            displayName: '处理状态',
            fieldType: 'single_select',
            definition: singleSelect(
              ['todo', '待跟进', 'gray'],
              ['in_progress', '进行中', 'blue'],
              ['done', '已完成', 'green']
            )
          },
          { key: 'summary', displayName: '详细纪要', fieldType: 'long_text' }
        ],
        views: [
          {
            displayName: '最新跟进',
            isDefault: true,
            viewType: 'grid',
            sorts: [{ fieldKey: 'followUpAt', direction: 'DESC' }]
          },
          {
            displayName: '跟进日历',
            viewType: 'calendar',
            calendar: { dateFieldKey: 'followUpAt', colorFieldKey: 'recordType' }
          }
        ],
        sampleRecords: [
          {
            key: 'fu-1',
            fields: {
              title: '首次需求沟通',
              recordType: 'call',
              customer: 'cust-acme',
              contact: 'contact-zhang',
              opportunity: 'opp-acme-crm',
              followUpAt: '$today-12dT10:30',
              status: 'done',
              summary: '确认现有 CRM 使用痛点与升级预算窗口。'
            }
          },
          {
            key: 'fu-2',
            fields: {
              title: 'CRM 方案演示',
              recordType: 'demo',
              customer: 'cust-acme',
              contact: 'contact-li',
              opportunity: 'opp-acme-crm',
              followUpAt: '$today-9dT14:00',
              status: 'done',
              summary: '演示客户看板、商机漏斗与合同回款联动。'
            }
          },
          {
            key: 'fu-3',
            fields: {
              title: '报价与商务条款沟通',
              recordType: 'negotiation',
              customer: 'cust-acme',
              contact: 'contact-zhang',
              opportunity: 'opp-acme-crm',
              followUpAt: '$today-6dT16:30:00',
              status: 'in_progress',
              summary: '客户希望延长付款周期，待内部审批后回复。'
            }
          },
          {
            key: 'fu-4',
            fields: {
              title: '数据中台方案评审',
              recordType: 'review',
              customer: 'cust-acme',
              contact: 'contact-li',
              opportunity: 'opp-acme-data',
              followUpAt: '$today-4dT09:30',
              status: 'todo',
              summary: '准备数据口径清单与实施排期，等待评审会反馈。'
            }
          },
          {
            key: 'fu-5',
            fields: {
              title: '云帆制造上线回访',
              recordType: 'followup',
              customer: 'cust-cloud',
              contact: 'contact-wang',
              opportunity: 'opp-cloud-mes',
              followUpAt: '$today-2dT11:00',
              status: 'done',
              summary: '一期上线稳定，客户对排产效率提升认可。'
            }
          },
          {
            key: 'fu-6',
            fields: {
              title: '青禾补货需求调研',
              recordType: 'demo',
              customer: 'cust-green',
              contact: 'contact-zhao',
              opportunity: 'opp-green-wms',
              followUpAt: '$today+3dT15:00',
              status: 'todo',
              summary: '预约门店补货流程演示，需提前准备样例数据。'
            }
          }
        ]
      },
      {
        key: 'contracts',
        displayName: '合同与回款',
        fields: [
          {
            key: 'contractNo',
            displayName: '合同编号',
            fieldType: 'short_text',
            unique: true,
            definition: requiredText()
          },
          {
            key: 'contractName',
            displayName: '合同名称',
            fieldType: 'short_text',
            definition: requiredText()
          },
          {
            key: 'customer',
            displayName: '签约客户',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'customers',
              labelFieldKey: 'customerName',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          {
            key: 'sourceOpportunity',
            displayName: '来源商机',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'opportunities',
              labelFieldKey: 'opportunityName',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          { key: 'contractAmount', displayName: '合同金额(万元)', fieldType: 'decimal' },
          { key: 'paidAmount', displayName: '已回款金额(万元)', fieldType: 'decimal' },
          { key: 'signDate', displayName: '签约日期', fieldType: 'date' },
          {
            key: 'paymentStatus',
            displayName: '回款状态',
            fieldType: 'single_select',
            definition: singleSelect(
              ['pending_invoice', '待开票', 'gray'],
              ['pending_payment', '待回款', 'amber'],
              ['partial', '部分回款', 'blue'],
              ['settled', '已结清', 'green'],
              ['overdue', '逾期', 'red']
            )
          },
          { key: 'plannedPaymentDate', displayName: '计划回款日期', fieldType: 'date' }
        ],
        views: [
          {
            displayName: '合同台账',
            isDefault: true,
            viewType: 'grid',
            sorts: [{ fieldKey: 'signDate', direction: 'DESC' }],
            frozenColumns: 1,
            columnSummaries: { contractAmount: 'sum', paidAmount: 'sum' }
          },
          {
            displayName: '回款日历',
            viewType: 'calendar',
            calendar: {
              dateFieldKey: 'plannedPaymentDate',
              colorFieldKey: 'paymentStatus'
            }
          },
          {
            displayName: '回款看板',
            viewType: 'kanban',
            kanban: {
              groupFieldKey: 'paymentStatus',
              cardFieldKeys: ['customer', 'contractAmount', 'plannedPaymentDate']
            }
          }
        ],
        sampleRecords: [
          {
            key: 'contract-acme-crm',
            fields: {
              contractNo: 'HT-2026-001',
              contractName: '星河科技 CRM 升级合同',
              customer: 'cust-acme',
              sourceOpportunity: 'opp-acme-crm',
              contractAmount: 118,
              paidAmount: 59,
              signDate: '$today-12d',
              paymentStatus: 'partial',
              plannedPaymentDate: '$today+7d'
            }
          },
          {
            key: 'contract-cloud-mes',
            fields: {
              contractNo: 'HT-2026-002',
              contractName: '云帆制造 MES 排产合同',
              customer: 'cust-cloud',
              sourceOpportunity: 'opp-cloud-mes',
              contractAmount: 300,
              paidAmount: 300,
              signDate: '$today-5d',
              paymentStatus: 'settled',
              plannedPaymentDate: '$today-2d'
            }
          },
          {
            key: 'contract-acme-data',
            fields: {
              contractNo: 'HT-2026-003',
              contractName: '星河科技 数据中台合同',
              customer: 'cust-acme',
              sourceOpportunity: 'opp-acme-data',
              contractAmount: 248,
              paidAmount: 0,
              signDate: '$today-2d',
              paymentStatus: 'pending_invoice',
              plannedPaymentDate: '$today+25d'
            }
          }
        ]
      }
    ]
  },
  {
    manifestVersion: 1,
    id: 'project-delivery',
    name: '项目交付与任务协作',
    category: 'productivity',
    version: '1.0.0',
    description:
      '以项目总览为枢纽串联里程碑迭代、任务拆解与问题风险，内置看板、日历、汇总与关联示例数据，适合交付型团队直接落地。',
    relationChain: ['项目总览', '里程碑与迭代', '任务拆解', '问题与风险'],
    tables: [
      {
        key: 'projects',
        displayName: '项目总览',
        fields: [
          {
            key: 'projectNo',
            displayName: '项目编号',
            fieldType: 'short_text',
            unique: true,
            definition: requiredText()
          },
          {
            key: 'projectName',
            displayName: '项目名称',
            fieldType: 'short_text',
            definition: requiredText()
          },
          {
            key: 'projectType',
            displayName: '项目类型',
            fieldType: 'single_select',
            definition: singleSelect(
              ['implementation', '实施交付', 'blue'],
              ['iteration', '产品迭代', 'cyan'],
              ['consulting', '咨询顾问', 'purple'],
              ['internal', '内部专项', 'gray']
            )
          },
          {
            key: 'projectStatus',
            displayName: '项目状态',
            fieldType: 'single_select',
            definition: singleSelect(
              ['planning', '规划中', 'gray'],
              ['in_progress', '进行中', 'blue'],
              ['acceptance', '验收中', 'amber'],
              ['done', '已完成', 'green'],
              ['paused', '已暂停', 'red']
            )
          },
          {
            key: 'priority',
            displayName: '优先级',
            fieldType: 'single_select',
            definition: singleSelect(
              ['high', '高', 'red'],
              ['medium', '中', 'amber'],
              ['low', '低', 'gray']
            )
          },
          { key: 'owner', displayName: '负责人', fieldType: 'short_text' },
          { key: 'budgetDays', displayName: '预算人天', fieldType: 'decimal' },
          { key: 'targetDeadline', displayName: '目标截止日', fieldType: 'date' },
          { key: 'goalScope', displayName: '项目目标与范围', fieldType: 'long_text' }
        ],
        views: [
          {
            displayName: '项目看板',
            isDefault: true,
            viewType: 'kanban',
            kanban: {
              groupFieldKey: 'projectStatus',
              cardFieldKeys: ['owner', 'targetDeadline', 'priority']
            }
          },
          {
            displayName: '在研项目',
            viewType: 'grid',
            filter: {
              kind: 'predicate',
              fieldKey: 'projectStatus',
              operator: 'EQ',
              value: { type: 'STRING', value: 'in_progress' }
            },
            frozenColumns: 1,
            columnSummaries: { budgetDays: 'sum' }
          },
          {
            displayName: '交付日历',
            viewType: 'calendar',
            calendar: { dateFieldKey: 'targetDeadline', colorFieldKey: 'priority' }
          }
        ],
        sampleRecords: [
          {
            key: 'proj-erp',
            fields: {
              projectNo: 'PRJ-001',
              projectName: '华东制造 ERP 实施',
              projectType: 'implementation',
              projectStatus: 'in_progress',
              priority: 'high',
              owner: '周航',
              budgetDays: 180,
              targetDeadline: '$today+20d',
              goalScope: '完成财务、采购与库存三大模块上线，替换旧系统手工台账。'
            }
          },
          {
            key: 'proj-app',
            fields: {
              projectNo: 'PRJ-002',
              projectName: '移动端体验升级',
              projectType: 'iteration',
              projectStatus: 'planning',
              priority: 'medium',
              owner: '林溪',
              budgetDays: 96,
              targetDeadline: '$today+35d',
              goalScope: '重构首页信息架构并优化列表加载性能，提升核心路径转化。'
            }
          },
          {
            key: 'proj-data',
            fields: {
              projectNo: 'PRJ-003',
              projectName: '数据看板专项',
              projectType: 'internal',
              projectStatus: 'acceptance',
              priority: 'low',
              owner: '陈默',
              budgetDays: 60,
              targetDeadline: '$today-5d',
              goalScope: '统一经营指标口径，上线管理驾驶舱并对齐周会使用流程。'
            }
          }
        ]
      },
      {
        key: 'milestones',
        displayName: '里程碑与迭代',
        fields: [
          {
            key: 'iterationName',
            displayName: '迭代名称',
            fieldType: 'short_text',
            definition: requiredText()
          },
          {
            key: 'project',
            displayName: '所属项目',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'projects',
              labelFieldKey: 'projectName',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          {
            key: 'phaseStatus',
            displayName: '阶段状态',
            fieldType: 'single_select',
            definition: singleSelect(
              ['not_started', '未开始', 'gray'],
              ['in_progress', '进行中', 'blue'],
              ['review', '评审中', 'amber'],
              ['released', '已发布', 'green']
            )
          },
          { key: 'startDate', displayName: '开始日期', fieldType: 'date' },
          { key: 'targetReleaseDate', displayName: '目标发布日', fieldType: 'date' },
          { key: 'completionRate', displayName: '完成度(%)', fieldType: 'integer' },
          { key: 'versionGoal', displayName: '版本目标说明', fieldType: 'long_text' }
        ],
        views: [
          {
            displayName: '迭代日历',
            isDefault: true,
            viewType: 'calendar',
            calendar: { dateFieldKey: 'targetReleaseDate', colorFieldKey: 'phaseStatus' }
          },
          {
            displayName: '迭代清单',
            viewType: 'grid',
            columnSummaries: { completionRate: 'avg' }
          }
        ],
        sampleRecords: [
          {
            key: 'mile-erp-1',
            fields: {
              iterationName: 'ERP 一期蓝图',
              project: 'proj-erp',
              phaseStatus: 'released',
              startDate: '$today-25d',
              targetReleaseDate: '$today-12d',
              completionRate: 100,
              versionGoal: '完成主数据梳理与蓝图评审，冻结一期上线范围。'
            }
          },
          {
            key: 'mile-erp-2',
            fields: {
              iterationName: 'ERP 二期上线',
              project: 'proj-erp',
              phaseStatus: 'in_progress',
              startDate: '$today-10d',
              targetReleaseDate: '$today+8d',
              completionRate: 65,
              versionGoal: '打通采购审批与库存盘点，完成关键用户验收。'
            }
          },
          {
            key: 'mile-app-1',
            fields: {
              iterationName: '移动端 1.0',
              project: 'proj-app',
              phaseStatus: 'in_progress',
              startDate: '$today-8d',
              targetReleaseDate: '$today+15d',
              completionRate: 40,
              versionGoal: '重构首页信息架构并完成列表首屏性能专项。'
            }
          },
          {
            key: 'mile-data-1',
            fields: {
              iterationName: '看板 Beta',
              project: 'proj-data',
              phaseStatus: 'review',
              startDate: '$today-20d',
              targetReleaseDate: '$today+2d',
              completionRate: 85,
              versionGoal: '对齐 12 项核心指标口径并交付管理驾驶舱 Beta。'
            }
          }
        ]
      },
      {
        key: 'tasks',
        displayName: '任务拆解',
        fields: [
          {
            key: 'taskNo',
            displayName: '任务编号',
            fieldType: 'short_text',
            unique: true,
            definition: requiredText()
          },
          {
            key: 'taskTitle',
            displayName: '任务标题',
            fieldType: 'short_text',
            definition: requiredText()
          },
          {
            key: 'project',
            displayName: '所属项目',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'projects',
              labelFieldKey: 'projectName',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          {
            key: 'iteration',
            displayName: '所属迭代',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'milestones',
              labelFieldKey: 'iterationName',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          {
            key: 'status',
            displayName: '状态',
            fieldType: 'single_select',
            definition: singleSelect(
              ['todo', '待处理', 'gray'],
              ['in_progress', '进行中', 'blue'],
              ['blocked', '受阻', 'red'],
              ['done', '已完成', 'green']
            )
          },
          {
            key: 'priority',
            displayName: '优先级',
            fieldType: 'single_select',
            definition: singleSelect(
              ['high', '高', 'red'],
              ['medium', '中', 'amber'],
              ['low', '低', 'gray']
            )
          },
          {
            key: 'tags',
            displayName: '标签',
            fieldType: 'multi_select',
            definition: multiSelect(
              ['frontend', '前端', 'cyan'],
              ['backend', '后端', 'blue'],
              ['design', '设计', 'purple'],
              ['testing', '测试', 'amber'],
              ['docs', '文档', 'green']
            )
          },
          { key: 'estimatedHours', displayName: '预计工时(h)', fieldType: 'decimal' },
          { key: 'dueDate', displayName: '截止日期', fieldType: 'date' },
          { key: 'executionNotes', displayName: '执行说明', fieldType: 'long_text' }
        ],
        views: [
          {
            displayName: '任务看板',
            isDefault: true,
            viewType: 'kanban',
            kanban: {
              groupFieldKey: 'status',
              cardFieldKeys: ['project', 'priority', 'dueDate']
            }
          },
          {
            displayName: '排期日历',
            viewType: 'calendar',
            calendar: { dateFieldKey: 'dueDate', colorFieldKey: 'priority' }
          },
          {
            displayName: '任务台账',
            viewType: 'grid',
            sorts: [{ fieldKey: 'dueDate', direction: 'ASC' }],
            frozenColumns: 1,
            columnSummaries: { estimatedHours: 'sum' }
          }
        ],
        sampleRecords: [
          {
            key: 'task-1',
            fields: {
              taskNo: 'TASK-101',
              taskTitle: '客户主数据清洗',
              project: 'proj-erp',
              iteration: 'mile-erp-2',
              status: 'done',
              priority: 'high',
              tags: ['backend', 'testing'],
              estimatedHours: 16,
              dueDate: '$today-3d',
              executionNotes: '已按客户编码去重并补齐行业与区域字段。'
            }
          },
          {
            key: 'task-2',
            fields: {
              taskNo: 'TASK-102',
              taskTitle: '采购审批流联调',
              project: 'proj-erp',
              iteration: 'mile-erp-2',
              status: 'in_progress',
              priority: 'high',
              tags: ['backend', 'frontend'],
              estimatedHours: 24,
              dueDate: '$today+4d',
              executionNotes: '等待第三方审批接口联调环境，先完成前端表单校验。'
            }
          },
          {
            key: 'task-3',
            fields: {
              taskNo: 'TASK-103',
              taskTitle: '上线培训材料',
              project: 'proj-erp',
              iteration: 'mile-erp-2',
              status: 'todo',
              priority: 'medium',
              tags: ['docs', 'design'],
              estimatedHours: 8,
              dueDate: '$today+7d',
              executionNotes: '按采购、库存、财务三个角色拆分操作手册。'
            }
          },
          {
            key: 'task-4',
            fields: {
              taskNo: 'TASK-104',
              taskTitle: '首页信息架构评审',
              project: 'proj-app',
              iteration: 'mile-app-1',
              status: 'in_progress',
              priority: 'medium',
              tags: ['design'],
              estimatedHours: 6,
              dueDate: '$today+6d',
              executionNotes: '与增长团队确认首页模块优先级与入口层级。'
            }
          },
          {
            key: 'task-5',
            fields: {
              taskNo: 'TASK-105',
              taskTitle: '移动端列表性能优化',
              project: 'proj-app',
              iteration: 'mile-app-1',
              status: 'blocked',
              priority: 'high',
              tags: ['frontend'],
              estimatedHours: 12,
              dueDate: '$today+12d',
              executionNotes: '依赖图片懒加载组件升级，暂被测试环境阻塞。'
            }
          },
          {
            key: 'task-6',
            fields: {
              taskNo: 'TASK-106',
              taskTitle: '指标口径对齐',
              project: 'proj-data',
              iteration: 'mile-data-1',
              status: 'done',
              priority: 'medium',
              tags: ['backend', 'docs'],
              estimatedHours: 10,
              dueDate: '$today-1d',
              executionNotes: '经营指标口径已同步至数据字典并完成评审。'
            }
          },
          {
            key: 'task-7',
            fields: {
              taskNo: 'TASK-107',
              taskTitle: '看板筛选器开发',
              project: 'proj-data',
              iteration: 'mile-data-1',
              status: 'in_progress',
              priority: 'low',
              tags: ['frontend'],
              estimatedHours: 14,
              dueDate: '$today+2d',
              executionNotes: '支持按区域与时间范围联动筛选核心指标。'
            }
          }
        ]
      },
      {
        key: 'risks',
        displayName: '问题与风险',
        fields: [
          {
            key: 'riskTitle',
            displayName: '问题标题',
            fieldType: 'short_text',
            definition: requiredText()
          },
          {
            key: 'project',
            displayName: '关联项目',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'projects',
              labelFieldKey: 'projectName',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          {
            key: 'task',
            displayName: '关联任务',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'tasks',
              labelFieldKey: 'taskTitle',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          {
            key: 'severity',
            displayName: '严重程度',
            fieldType: 'single_select',
            definition: singleSelect(
              ['critical', '严重', 'red'],
              ['high', '高', 'orange'],
              ['medium', '中', 'amber'],
              ['low', '低', 'gray']
            )
          },
          {
            key: 'resolutionStatus',
            displayName: '处理状态',
            fieldType: 'single_select',
            definition: singleSelect(
              ['open', '待处理', 'gray'],
              ['mitigating', '处理中', 'blue'],
              ['resolved', '已解决', 'green'],
              ['accepted', '已接受', 'purple']
            )
          },
          { key: 'raisedDate', displayName: '提出日期', fieldType: 'date' },
          { key: 'mitigationPlan', displayName: '应对方案', fieldType: 'long_text' },
          { key: 'siteAttachment', displayName: '现场附件', fieldType: 'attachment' }
        ],
        views: [
          {
            displayName: '风险看板',
            isDefault: true,
            viewType: 'kanban',
            kanban: {
              groupFieldKey: 'resolutionStatus',
              cardFieldKeys: ['project', 'severity', 'raisedDate']
            }
          },
          {
            displayName: '问题台账',
            viewType: 'grid',
            sorts: [{ fieldKey: 'raisedDate', direction: 'DESC' }]
          }
        ],
        sampleRecords: [
          {
            key: 'risk-1',
            fields: {
              riskTitle: '客户历史数据字段缺失',
              project: 'proj-erp',
              task: 'task-1',
              severity: 'high',
              resolutionStatus: 'mitigating',
              raisedDate: '$today-5d',
              mitigationPlan: '制定字段映射补录清单，安排业务方在两天内确认缺失项。'
            }
          },
          {
            key: 'risk-2',
            fields: {
              riskTitle: '第三方审批接口限流',
              project: 'proj-erp',
              task: 'task-2',
              severity: 'critical',
              resolutionStatus: 'open',
              raisedDate: '$today-2d',
              mitigationPlan: '申请提高联调接口配额，并增加请求队列与失败重试。'
            }
          },
          {
            key: 'risk-3',
            fields: {
              riskTitle: '测试设备不足',
              project: 'proj-app',
              task: 'task-5',
              severity: 'medium',
              resolutionStatus: 'resolved',
              raisedDate: '$today-9d',
              mitigationPlan: '协调两台测试机并启用云端真机，性能测试已恢复。'
            }
          }
        ]
      }
    ]
  },
  {
    manifestVersion: 1,
    id: 'content-studio',
    name: '内容创作与素材画廊',
    category: 'content',
    version: '1.0.0',
    description:
      '从选题排期、灵感素材画廊到脚本成稿与发布数据复盘全流程覆盖，内置日历、画廊、看板与汇总视图，适合自媒体与内容团队。',
    relationChain: ['内容选题与排期', '灵感与素材画廊', '脚本与成稿', '发布数据复盘'],
    tables: [
      {
        key: 'topics',
        displayName: '内容选题与排期',
        fields: [
          {
            key: 'topicNo',
            displayName: '选题编号',
            fieldType: 'short_text',
            unique: true,
            definition: requiredText()
          },
          {
            key: 'topicTitle',
            displayName: '选题标题',
            fieldType: 'short_text',
            definition: requiredText()
          },
          {
            key: 'columnName',
            displayName: '内容栏目',
            fieldType: 'single_select',
            definition: singleSelect(
              ['review', '深度测评', 'blue'],
              ['tutorial', '实操教程', 'cyan'],
              ['news', '行业观察', 'purple'],
              ['vlog', '场景 Vlog', 'green']
            )
          },
          {
            key: 'productionStage',
            displayName: '制作阶段',
            fieldType: 'single_select',
            definition: singleSelect(
              ['idea', '选题中', 'gray'],
              ['scripting', '脚本撰写', 'blue'],
              ['filming', '拍摄剪辑', 'amber'],
              ['review', '审核中', 'purple'],
              ['published', '已发布', 'green']
            )
          },
          {
            key: 'platforms',
            displayName: '分发平台',
            fieldType: 'multi_select',
            definition: multiSelect(
              ['bilibili', 'B站', 'cyan'],
              ['xiaohongshu', '小红书', 'red'],
              ['douyin', '抖音', 'gray'],
              ['wechat', '公众号', 'green'],
              ['youtube', 'YouTube', 'orange']
            )
          },
          { key: 'scheduledPublishDate', displayName: '计划发布日', fieldType: 'date' },
          { key: 'cover', displayName: '封面图', fieldType: 'attachment' },
          { key: 'publishUrl', displayName: '发布链接', fieldType: 'url' },
          { key: 'hookOutline', displayName: '核心钩子与大纲', fieldType: 'long_text' },
          { key: 'reviewNotes', displayName: '复盘要点', fieldType: 'long_text' }
        ],
        views: [
          {
            displayName: '选题日历',
            isDefault: true,
            viewType: 'calendar',
            calendar: {
              dateFieldKey: 'scheduledPublishDate',
              colorFieldKey: 'productionStage'
            }
          },
          {
            displayName: '制作看板',
            viewType: 'kanban',
            kanban: {
              groupFieldKey: 'productionStage',
              cardFieldKeys: ['columnName', 'scheduledPublishDate', 'platforms']
            }
          },
          {
            displayName: '全部选题',
            viewType: 'grid',
            sorts: [{ fieldKey: 'scheduledPublishDate', direction: 'DESC' }],
            frozenColumns: 1
          }
        ],
        sampleRecords: [
          {
            key: 'topic-1',
            fields: {
              topicNo: 'TP-001',
              topicTitle: 'AI 表格自动化实测：一周省下 10 小时',
              columnName: 'review',
              productionStage: 'published',
              platforms: ['bilibili', 'xiaohongshu'],
              scheduledPublishDate: '$today-10d',
              publishUrl: 'https://www.bilibili.com/video/BV1demo001',
              hookOutline: '开场展示一周排期表，再用三个真实场景演示自动化整理与提醒。',
              reviewNotes: '开头 15 秒留存高于均值，评论区对模板领取转化明显。'
            }
          },
          {
            key: 'topic-2',
            fields: {
              topicNo: 'TP-002',
              topicTitle: '三步搭建个人 CRM 模板',
              columnName: 'tutorial',
              productionStage: 'filming',
              platforms: ['xiaohongshu', 'wechat'],
              scheduledPublishDate: '$today+3d',
              hookOutline: '痛点切入：客户信息散落聊天记录，演示三步搭建可复用 CRM。',
              reviewNotes: '脚本已通过，拍摄时注意展示移动端同步效果。'
            }
          },
          {
            key: 'topic-3',
            fields: {
              topicNo: 'TP-003',
              topicTitle: '用看板管理内容选题排期',
              columnName: 'tutorial',
              productionStage: 'scripting',
              platforms: ['bilibili', 'douyin'],
              scheduledPublishDate: '$today+6d',
              hookOutline: '展示从灵感收集到发布复盘的四列看板，以及每周批量排期方法。',
              reviewNotes: '需要补充一个团队协作案例。'
            }
          },
          {
            key: 'topic-4',
            fields: {
              topicNo: 'TP-004',
              topicTitle: '2026 本地优先工具趋势观察',
              columnName: 'news',
              productionStage: 'idea',
              platforms: ['wechat', 'youtube'],
              scheduledPublishDate: '$today+12d',
              hookOutline: '从数据主权、离线可用与 AI 接入三个维度盘点本地优先工具趋势。',
              reviewNotes: '待收集三家行业报告数据作为论据。'
            }
          },
          {
            key: 'topic-5',
            fields: {
              topicNo: 'TP-005',
              topicTitle: '桌面工作台 Vlog：一天的工作流',
              columnName: 'vlog',
              productionStage: 'review',
              platforms: ['bilibili', 'xiaohongshu', 'douyin'],
              scheduledPublishDate: '$today+1d',
              hookOutline: '跟拍从早间选题到晚间复盘的完整工作流，突出桌面端沉浸体验。',
              reviewNotes: '成片节奏偏慢，建议压缩中段空镜。'
            }
          }
        ]
      },
      {
        key: 'assets',
        displayName: '灵感与素材画廊',
        fields: [
          {
            key: 'assetName',
            displayName: '素材名称',
            fieldType: 'short_text',
            definition: requiredText()
          },
          { key: 'coverPreview', displayName: '封面预览', fieldType: 'attachment' },
          {
            key: 'topic',
            displayName: '关联选题',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'topics',
              labelFieldKey: 'topicTitle',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          {
            key: 'assetType',
            displayName: '素材类型',
            fieldType: 'single_select',
            definition: singleSelect(
              ['image', '图片', 'blue'],
              ['video', '视频', 'purple'],
              ['audio', '音频', 'cyan'],
              ['doc', '文档', 'gray']
            )
          },
          {
            key: 'styleTags',
            displayName: '风格标签',
            fieldType: 'multi_select',
            definition: multiSelect(
              ['minimal', '极简', 'gray'],
              ['retro', '复古', 'amber'],
              ['bold', '高饱和', 'red'],
              ['tech', '科技感', 'blue'],
              ['lifestyle', '生活方式', 'green']
            )
          },
          { key: 'sourceUrl', displayName: '来源网址', fieldType: 'url' },
          {
            key: 'adoptionStatus',
            displayName: '采纳状态',
            fieldType: 'single_select',
            definition: singleSelect(
              ['candidate', '待筛选', 'gray'],
              ['adopted', '已采纳', 'green'],
              ['rejected', '已弃用', 'red']
            )
          },
          { key: 'inspirationNotes', displayName: '灵感笔记', fieldType: 'long_text' }
        ],
        views: [
          {
            displayName: '灵感画廊',
            isDefault: true,
            viewType: 'gallery',
            gallery: {
              coverFieldKey: 'coverPreview',
              coverFit: 'cover',
              cardSize: 'medium',
              cardFieldKeys: ['assetType', 'styleTags', 'adoptionStatus']
            }
          },
          {
            displayName: '按类型看板',
            viewType: 'kanban',
            kanban: {
              groupFieldKey: 'assetType',
              cardFieldKeys: ['topic', 'adoptionStatus']
            }
          },
          {
            displayName: '素材台账',
            viewType: 'grid'
          }
        ],
        sampleRecords: [
          {
            key: 'asset-1',
            fields: {
              assetName: '片头科技网格动效',
              topic: 'topic-1',
              assetType: 'video',
              styleTags: ['tech', 'minimal'],
              sourceUrl: 'https://www.pexels.com/video/demo-001',
              adoptionStatus: 'adopted',
              inspirationNotes: '可用于自动化实测开场，突出数据在网格中流动的感觉。'
            }
          },
          {
            key: 'asset-2',
            fields: {
              assetName: '极简办公桌面照片',
              topic: 'topic-2',
              assetType: 'image',
              styleTags: ['minimal', 'lifestyle'],
              sourceUrl: 'https://unsplash.com/photos/demo-002',
              adoptionStatus: 'adopted',
              inspirationNotes: '作为个人 CRM 模板封面图，留白适合叠加标题。'
            }
          },
          {
            key: 'asset-3',
            fields: {
              assetName: '复古胶片转场素材',
              topic: 'topic-5',
              assetType: 'video',
              styleTags: ['retro'],
              sourceUrl: 'https://www.pexels.com/video/demo-003',
              adoptionStatus: 'candidate',
              inspirationNotes: '适合 Vlog 场景切换，需确认授权范围。'
            }
          },
          {
            key: 'asset-4',
            fields: {
              assetName: '数据图表配色参考',
              topic: 'topic-4',
              assetType: 'image',
              styleTags: ['bold', 'tech'],
              sourceUrl: 'https://dribbble.com/shots/demo-004',
              adoptionStatus: 'candidate',
              inspirationNotes: '高饱和图表配色可复用于趋势观察中的数据页。'
            }
          }
        ]
      },
      {
        key: 'scripts',
        displayName: '脚本与成稿',
        fields: [
          {
            key: 'scriptTitle',
            displayName: '稿件标题',
            fieldType: 'short_text',
            definition: requiredText()
          },
          {
            key: 'topic',
            displayName: '关联选题',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'topics',
              labelFieldKey: 'topicTitle',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          {
            key: 'scriptStatus',
            displayName: '稿件状态',
            fieldType: 'single_select',
            definition: singleSelect(
              ['draft', '草稿', 'gray'],
              ['writing', '撰写中', 'blue'],
              ['review', '待审核', 'amber'],
              ['approved', '已通过', 'green'],
              ['revising', '需修改', 'red']
            )
          },
          { key: 'estimatedDurationMinutes', displayName: '预估时长(分)', fieldType: 'decimal' },
          { key: 'updatedAt', displayName: '更新时间', fieldType: 'datetime' },
          { key: 'scriptBody', displayName: '脚本正文', fieldType: 'long_text' },
          { key: 'referenceAttachments', displayName: '参考附件', fieldType: 'attachment' }
        ],
        views: [
          {
            displayName: '稿件列表',
            isDefault: true,
            viewType: 'grid',
            sorts: [{ fieldKey: 'updatedAt', direction: 'DESC' }]
          },
          {
            displayName: '审核看板',
            viewType: 'kanban',
            kanban: {
              groupFieldKey: 'scriptStatus',
              cardFieldKeys: ['topic', 'estimatedDurationMinutes', 'updatedAt']
            }
          }
        ],
        sampleRecords: [
          {
            key: 'script-1',
            fields: {
              scriptTitle: 'AI 表格自动化实测脚本',
              topic: 'topic-1',
              scriptStatus: 'approved',
              estimatedDurationMinutes: 8.5,
              updatedAt: '$today-9dT18:20',
              scriptBody: '开场钩子、三个自动化场景演示、模板领取引导与结尾复盘。'
            }
          },
          {
            key: 'script-2',
            fields: {
              scriptTitle: '个人 CRM 模板脚本',
              topic: 'topic-2',
              scriptStatus: 'revising',
              estimatedDurationMinutes: 7,
              updatedAt: '$today-1dT21:10',
              scriptBody: '按客户、联系人、商机三张表逐步搭建，并演示看板与提醒。'
            }
          },
          {
            key: 'script-3',
            fields: {
              scriptTitle: '内容排期看板脚本',
              topic: 'topic-3',
              scriptStatus: 'writing',
              estimatedDurationMinutes: 6,
              updatedAt: '$today-2dT11:05',
              scriptBody: '从灵感收集到发布复盘，展示看板分组与周排期节奏。'
            }
          },
          {
            key: 'script-4',
            fields: {
              scriptTitle: 'Vlog 工作流口播稿',
              topic: 'topic-5',
              scriptStatus: 'review',
              estimatedDurationMinutes: 9.5,
              updatedAt: '$todayT09:15',
              scriptBody: '口播串联一天工作节点，强调本地优先与专注体验。'
            }
          }
        ]
      },
      {
        key: 'analytics',
        displayName: '发布数据复盘',
        fields: [
          {
            key: 'reviewTitle',
            displayName: '复盘记录',
            fieldType: 'short_text',
            definition: requiredText()
          },
          {
            key: 'topic',
            displayName: '关联选题',
            fieldType: 'relation',
            relationTarget: {
              targetTableKey: 'topics',
              labelFieldKey: 'topicTitle',
              cardinality: 'SINGLE',
              onDelete: 'SET_NULL'
            }
          },
          {
            key: 'platform',
            displayName: '发布平台',
            fieldType: 'single_select',
            definition: singleSelect(
              ['bilibili', 'B 站', 'cyan'],
              ['xiaohongshu', '小红书', 'red'],
              ['douyin', '抖音', 'gray'],
              ['wechat', '公众号', 'green'],
              ['youtube', 'YouTube', 'orange']
            )
          },
          { key: 'statsDate', displayName: '统计日期', fieldType: 'date' },
          { key: 'impressions', displayName: '曝光量', fieldType: 'integer' },
          { key: 'views', displayName: '阅读/播放量', fieldType: 'integer' },
          { key: 'likesSaves', displayName: '点赞收藏', fieldType: 'integer' },
          { key: 'interactionsLeads', displayName: '互动/线索数', fieldType: 'integer' },
          { key: 'reviewConclusion', displayName: '复盘结论', fieldType: 'long_text' }
        ],
        views: [
          {
            displayName: '数据总览',
            isDefault: true,
            viewType: 'grid',
            columnSummaries: {
              impressions: 'sum',
              views: 'sum',
              likesSaves: 'sum',
              interactionsLeads: 'sum'
            }
          },
          {
            displayName: '按平台看',
            viewType: 'kanban',
            kanban: {
              groupFieldKey: 'platform',
              cardFieldKeys: ['statsDate', 'views', 'interactionsLeads']
            }
          }
        ],
        sampleRecords: [
          {
            key: 'stats-1',
            fields: {
              reviewTitle: 'TP-001 B站首周数据',
              topic: 'topic-1',
              platform: 'bilibili',
              statsDate: '$today-3d',
              impressions: 128000,
              views: 46200,
              likesSaves: 3800,
              interactionsLeads: 126,
              reviewConclusion: '开场钩子有效，评论区模板需求集中，下条可加快节奏。'
            }
          },
          {
            key: 'stats-2',
            fields: {
              reviewTitle: 'TP-001 小红书首周数据',
              topic: 'topic-1',
              platform: 'xiaohongshu',
              statsDate: '$today-3d',
              impressions: 86000,
              views: 21400,
              likesSaves: 1700,
              interactionsLeads: 88,
              reviewConclusion: '收藏率高，封面标题可继续突出省时数字。'
            }
          },
          {
            key: 'stats-3',
            fields: {
              reviewTitle: '个人 CRM 模板预告数据',
              topic: 'topic-2',
              platform: 'xiaohongshu',
              statsDate: '$today-1d',
              impressions: 32000,
              views: 9800,
              likesSaves: 760,
              interactionsLeads: 41,
              reviewConclusion: '预告互动良好，正片需保证步骤清晰可复现。'
            }
          },
          {
            key: 'stats-4',
            fields: {
              reviewTitle: '趋势观察公众号打开数据',
              topic: 'topic-4',
              platform: 'wechat',
              statsDate: '$today-2d',
              impressions: 19000,
              views: 5200,
              likesSaves: 310,
              interactionsLeads: 27,
              reviewConclusion: '标题偏学术，后续可加入具体工具清单提升打开率。'
            }
          }
        ]
      }
    ]
  },
  {
    manifestVersion: 1,
    id: 'personal-hub',
    name: '个人知识、订阅与资产中心',
    category: 'personal',
    version: '1.0.0',
    description:
      '把书影音笔记、订阅固定支出与数码设备资产集中到一个本地 Base，内置封面画廊、续费与保修日历、支出汇总与看板视图。',
    relationChain: ['书影音与深度笔记', '订阅与固定支出', '数码设备与个人资产'],
    tables: [
      {
        key: 'library',
        displayName: '书影音与深度笔记',
        fields: [
          {
            key: 'title',
            displayName: '作品名称',
            fieldType: 'short_text',
            definition: requiredText()
          },
          { key: 'cover', displayName: '封面图', fieldType: 'attachment' },
          {
            key: 'mediumType',
            displayName: '媒介类型',
            fieldType: 'single_select',
            definition: singleSelect(
              ['book', '书籍', 'blue'],
              ['movie', '电影', 'purple'],
              ['series', '剧集', 'cyan'],
              ['podcast', '播客', 'amber'],
              ['article', '长文', 'green']
            )
          },
          {
            key: 'progressStatus',
            displayName: '进度状态',
            fieldType: 'single_select',
            definition: singleSelect(
              ['wishlist', '想读/想看', 'gray'],
              ['in_progress', '进行中', 'blue'],
              ['finished', '已完成', 'green'],
              ['paused', '搁置', 'amber']
            )
          },
          { key: 'personalRating', displayName: '个人评分', fieldType: 'integer' },
          {
            key: 'topicTags',
            displayName: '主题标签',
            fieldType: 'multi_select',
            definition: multiSelect(
              ['business', '商业', 'blue'],
              ['tech', '科技', 'cyan'],
              ['history', '历史', 'amber'],
              ['philosophy', '哲学', 'purple'],
              ['design', '设计', 'pink']
            )
          },
          { key: 'sourceUrl', displayName: '来源链接', fieldType: 'url' },
          { key: 'finishedDate', displayName: '完成日期', fieldType: 'date' },
          { key: 'excerptReflection', displayName: '摘录与思考', fieldType: 'long_text' }
        ],
        views: [
          {
            displayName: '封面画廊',
            isDefault: true,
            viewType: 'gallery',
            gallery: {
              coverFieldKey: 'cover',
              coverFit: 'cover',
              cardSize: 'medium',
              cardFieldKeys: ['mediumType', 'progressStatus', 'personalRating']
            }
          },
          {
            displayName: '进度看板',
            viewType: 'kanban',
            kanban: {
              groupFieldKey: 'progressStatus',
              cardFieldKeys: ['mediumType', 'personalRating', 'finishedDate']
            }
          },
          {
            displayName: '精选书单',
            viewType: 'grid',
            filter: {
              kind: 'predicate',
              fieldKey: 'progressStatus',
              operator: 'EQ',
              value: { type: 'STRING', value: 'finished' }
            },
            sorts: [{ fieldKey: 'personalRating', direction: 'DESC' }],
            frozenColumns: 1,
            columnSummaries: { personalRating: 'avg' }
          }
        ],
        sampleRecords: [
          {
            key: 'lib-1',
            fields: {
              title: '系统之美',
              mediumType: 'book',
              progressStatus: 'finished',
              personalRating: 5,
              topicTags: ['business', 'philosophy'],
              sourceUrl: 'https://book.douban.com/subject/demo-001',
              finishedDate: '$today-15d',
              excerptReflection: '存量与流量的视角让复杂问题拆解更清晰，适合反复回看。'
            }
          },
          {
            key: 'lib-2',
            fields: {
              title: '置身事内',
              mediumType: 'book',
              progressStatus: 'in_progress',
              personalRating: 4,
              topicTags: ['business', 'history'],
              sourceUrl: 'https://book.douban.com/subject/demo-002',
              excerptReflection: '从地方政府投融资视角理解产业政策，案例详实。'
            }
          },
          {
            key: 'lib-3',
            fields: {
              title: '奥本海默',
              mediumType: 'movie',
              progressStatus: 'finished',
              personalRating: 5,
              topicTags: ['history'],
              sourceUrl: 'https://movie.douban.com/subject/demo-003',
              finishedDate: '$today-6d',
              excerptReflection: '科学伦理与组织决策的张力令人印象深刻。'
            }
          },
          {
            key: 'lib-4',
            fields: {
              title: '设计中的设计',
              mediumType: 'book',
              progressStatus: 'wishlist',
              topicTags: ['design'],
              sourceUrl: 'https://book.douban.com/subject/demo-004',
              excerptReflection: '待读，关注日常物件中的设计观察方法。'
            }
          }
        ]
      },
      {
        key: 'subscriptions',
        displayName: '订阅与固定支出',
        fields: [
          {
            key: 'serviceName',
            displayName: '服务名称',
            fieldType: 'short_text',
            definition: requiredText()
          },
          {
            key: 'category',
            displayName: '类别',
            fieldType: 'single_select',
            definition: singleSelect(
              ['ai', 'AI 工具', 'purple'],
              ['cloud', '云服务', 'blue'],
              ['media', '影音会员', 'pink'],
              ['productivity', '效率软件', 'cyan'],
              ['life', '生活服务', 'green']
            )
          },
          {
            key: 'billingCycle',
            displayName: '计费周期',
            fieldType: 'single_select',
            definition: singleSelect(
              ['monthly', '月付', 'blue'],
              ['quarterly', '季付', 'cyan'],
              ['yearly', '年付', 'amber'],
              ['lifetime', '买断', 'green']
            )
          },
          { key: 'cycleAmount', displayName: '单期金额(元)', fieldType: 'decimal' },
          { key: 'monthlyEquivalent', displayName: '折合月费(元)', fieldType: 'decimal' },
          { key: 'nextRenewalDate', displayName: '下次续费日', fieldType: 'date' },
          { key: 'autoRenew', displayName: '自动续费', fieldType: 'boolean' },
          { key: 'manageUrl', displayName: '管理后台', fieldType: 'url' },
          { key: 'usageReview', displayName: '使用评价', fieldType: 'long_text' }
        ],
        views: [
          {
            displayName: '支出明细',
            isDefault: true,
            viewType: 'grid',
            sorts: [{ fieldKey: 'nextRenewalDate', direction: 'ASC' }],
            frozenColumns: 1,
            columnSummaries: { monthlyEquivalent: 'sum', autoRenew: 'checked_count' }
          },
          {
            displayName: '续费日历',
            viewType: 'calendar',
            calendar: { dateFieldKey: 'nextRenewalDate', colorFieldKey: 'category' }
          },
          {
            displayName: '按类别看板',
            viewType: 'kanban',
            kanban: {
              groupFieldKey: 'category',
              cardFieldKeys: ['cycleAmount', 'monthlyEquivalent', 'nextRenewalDate']
            }
          }
        ],
        sampleRecords: [
          {
            key: 'sub-1',
            fields: {
              serviceName: 'AI 编程助手 Pro',
              category: 'ai',
              billingCycle: 'monthly',
              cycleAmount: 140,
              monthlyEquivalent: 140,
              nextRenewalDate: '$today+5d',
              autoRenew: true,
              manageUrl: 'https://console.example.com/billing/ai',
              usageReview: '每日高频使用，代码补全与重构收益明显。'
            }
          },
          {
            key: 'sub-2',
            fields: {
              serviceName: '云端对象存储 200GB',
              category: 'cloud',
              billingCycle: 'yearly',
              cycleAmount: 300,
              monthlyEquivalent: 25,
              nextRenewalDate: '$today+32d',
              autoRenew: true,
              manageUrl: 'https://console.example.com/billing/cloud',
              usageReview: '备份照片与文档足够用，年付更划算。'
            }
          },
          {
            key: 'sub-3',
            fields: {
              serviceName: '视频流媒体会员',
              category: 'media',
              billingCycle: 'monthly',
              cycleAmount: 45,
              monthlyEquivalent: 45,
              nextRenewalDate: '$today-2d',
              autoRenew: true,
              manageUrl: 'https://console.example.com/billing/media',
              usageReview: '追剧频率下降，准备关闭自动续费按需开通。'
            }
          },
          {
            key: 'sub-4',
            fields: {
              serviceName: '季度灵感订阅',
              category: 'productivity',
              billingCycle: 'quarterly',
              cycleAmount: 66,
              monthlyEquivalent: 22,
              nextRenewalDate: '$today+18d',
              autoRenew: false,
              manageUrl: 'https://console.example.com/billing/notes',
              usageReview: '选题素材质量高，按季续费无压力。'
            }
          },
          {
            key: 'sub-5',
            fields: {
              serviceName: '家庭网盘空间',
              category: 'life',
              billingCycle: 'monthly',
              cycleAmount: 18,
              monthlyEquivalent: 18,
              nextRenewalDate: '$today+12d',
              autoRenew: true,
              manageUrl: 'https://console.example.com/billing/family',
              usageReview: '家人共享相册使用频繁，保留必要。'
            }
          }
        ]
      },
      {
        key: 'devices',
        displayName: '数码设备与个人资产',
        fields: [
          {
            key: 'assetNo',
            displayName: '资产编号',
            fieldType: 'short_text',
            unique: true,
            definition: requiredText()
          },
          {
            key: 'itemName',
            displayName: '物品名称',
            fieldType: 'short_text',
            definition: requiredText()
          },
          {
            key: 'category',
            displayName: '分类',
            fieldType: 'single_select',
            definition: singleSelect(
              ['computer', '电脑整机', 'blue'],
              ['mobile', '手机平板', 'cyan'],
              ['audio', '影音设备', 'purple'],
              ['peripheral', '桌面外设', 'amber'],
              ['home', '智能家居', 'green']
            )
          },
          { key: 'photo', displayName: '外观照片', fieldType: 'attachment' },
          { key: 'purchasePrice', displayName: '购入价格(元)', fieldType: 'decimal' },
          { key: 'purchaseDate', displayName: '购入日期', fieldType: 'date' },
          { key: 'warrantyEndDate', displayName: '保修截止日', fieldType: 'date' },
          {
            key: 'usageStatus',
            displayName: '在用状态',
            fieldType: 'single_select',
            definition: singleSelect(
              ['in_use', '在用', 'green'],
              ['idle', '闲置', 'gray'],
              ['repair', '维修中', 'amber'],
              ['retired', '已退役', 'red']
            )
          },
          { key: 'serialNotes', displayName: '序列号与配件备注', fieldType: 'long_text' }
        ],
        views: [
          {
            displayName: '资产画廊',
            isDefault: true,
            viewType: 'gallery',
            gallery: {
              coverFieldKey: 'photo',
              coverFit: 'cover',
              cardSize: 'medium',
              cardFieldKeys: ['category', 'purchasePrice', 'usageStatus']
            }
          },
          {
            displayName: '资产清单',
            viewType: 'grid',
            sorts: [{ fieldKey: 'purchaseDate', direction: 'DESC' }],
            frozenColumns: 1,
            columnSummaries: { purchasePrice: 'sum' }
          },
          {
            displayName: '保修日历',
            viewType: 'calendar',
            calendar: { dateFieldKey: 'warrantyEndDate', colorFieldKey: 'usageStatus' }
          }
        ],
        sampleRecords: [
          {
            key: 'dev-1',
            fields: {
              assetNo: 'AST-001',
              itemName: 'MacBook Pro 14',
              category: 'computer',
              purchasePrice: 16999,
              purchaseDate: '$today-180d',
              warrantyEndDate: '$today+185d',
              usageStatus: 'in_use',
              serialNotes: 'M3 Pro / 36GB / 1TB，附带 96W 原装充电器。'
            }
          },
          {
            key: 'dev-2',
            fields: {
              assetNo: 'AST-002',
              itemName: 'iPhone 16 Pro',
              category: 'mobile',
              purchasePrice: 8999,
              purchaseDate: '$today-90d',
              warrantyEndDate: '$today+275d',
              usageStatus: 'in_use',
              serialNotes: '256GB 原色钛金属，配 MagSafe 透明壳。'
            }
          },
          {
            key: 'dev-3',
            fields: {
              assetNo: 'AST-003',
              itemName: '机械键盘 K2',
              category: 'peripheral',
              purchasePrice: 699,
              purchaseDate: '$today-45d',
              warrantyEndDate: '$today+320d',
              usageStatus: 'in_use',
              serialNotes: '青轴，附赠 Windows 键帽一套。'
            }
          },
          {
            key: 'dev-4',
            fields: {
              assetNo: 'AST-004',
              itemName: '降噪耳机 WH-1000XM5',
              category: 'audio',
              purchasePrice: 2299,
              purchaseDate: '$today-400d',
              warrantyEndDate: '$today-35d',
              usageStatus: 'idle',
              serialNotes: '耳罩已更换，收纳盒与音频线齐全。'
            }
          }
        ]
      }
    ]
  }
]
