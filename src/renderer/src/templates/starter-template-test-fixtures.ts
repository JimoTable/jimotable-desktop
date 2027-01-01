import type { StarterTemplateSummary } from '@shared/templates/starter-template-types'

export const STARTER_TEMPLATE_SUMMARIES_FIXTURE: StarterTemplateSummary[] = [
  {
    id: 'crm-pipeline',
    name: 'CRM 客户与商机管理',
    category: 'crm',
    version: '1.0.0',
    description: '覆盖客户、联系人、商机、跟进与合同回款的完整商业闭环。',
    relationChain: ['客户公司', '联系人', '销售商机', '跟进记录', '合同与回款'],
    tableCount: 5,
    totalFieldCount: 43,
    totalSampleRecordCount: 23,
    viewTypes: ['kanban', 'grid', 'calendar'],
    tables: [
      {
        key: 'customers',
        displayName: '客户公司',
        fieldCount: 9,
        fieldSummaries: [
          { displayName: '客户名称', fieldType: 'short_text', unique: true },
          { displayName: '年营收(万元)', fieldType: 'decimal' },
          { displayName: '客户状态', fieldType: 'single_select' }
        ],
        views: [
          { displayName: '客户状态看板', viewType: 'kanban', isDefault: true },
          { displayName: '重点大客户', viewType: 'grid', isDefault: false }
        ],
        sampleRecordCount: 4
      },
      {
        key: 'contracts',
        displayName: '合同与回款',
        fieldCount: 9,
        fieldSummaries: [
          { displayName: '合同编号', fieldType: 'short_text', unique: true },
          { displayName: '合同金额(万元)', fieldType: 'decimal' }
        ],
        views: [{ displayName: '合同台账', viewType: 'grid', isDefault: true }],
        sampleRecordCount: 3
      }
    ]
  },
  {
    id: 'project-delivery',
    name: '项目交付与任务协作',
    category: 'productivity',
    version: '1.0.0',
    description: '项目总览串联里程碑迭代、任务拆解与问题风险。',
    relationChain: ['项目总览', '里程碑与迭代', '任务拆解', '问题与风险'],
    tableCount: 4,
    totalFieldCount: 34,
    totalSampleRecordCount: 17,
    viewTypes: ['kanban', 'grid', 'calendar'],
    tables: [
      {
        key: 'projects',
        displayName: '项目总览',
        fieldCount: 9,
        fieldSummaries: [
          { displayName: '项目编号', fieldType: 'short_text', unique: true },
          { displayName: '项目名称', fieldType: 'short_text' }
        ],
        views: [
          { displayName: '项目看板', viewType: 'kanban', isDefault: true },
          { displayName: '在研项目', viewType: 'grid', isDefault: false }
        ],
        sampleRecordCount: 3
      }
    ]
  },
  {
    id: 'content-studio',
    name: '内容创作与素材画廊',
    category: 'content',
    version: '1.0.0',
    description: '从选题排期、灵感素材画廊到脚本成稿与发布数据复盘。',
    relationChain: ['内容选题与排期', '灵感与素材画廊', '脚本与成稿', '发布数据复盘'],
    tableCount: 4,
    totalFieldCount: 34,
    totalSampleRecordCount: 17,
    viewTypes: ['calendar', 'kanban', 'grid', 'gallery'],
    tables: [
      {
        key: 'topics',
        displayName: '内容选题与排期',
        fieldCount: 10,
        fieldSummaries: [
          { displayName: '选题编号', fieldType: 'short_text', unique: true },
          { displayName: '封面图', fieldType: 'attachment' }
        ],
        views: [
          { displayName: '选题日历', viewType: 'calendar', isDefault: true },
          { displayName: '制作看板', viewType: 'kanban', isDefault: false }
        ],
        sampleRecordCount: 5
      },
      {
        key: 'assets',
        displayName: '灵感与素材画廊',
        fieldCount: 8,
        fieldSummaries: [
          { displayName: '素材名称', fieldType: 'short_text' },
          { displayName: '封面预览', fieldType: 'attachment' }
        ],
        views: [
          { displayName: '灵感画廊', viewType: 'gallery', isDefault: true },
          { displayName: '按类型看板', viewType: 'kanban', isDefault: false }
        ],
        sampleRecordCount: 4
      }
    ]
  },
  {
    id: 'personal-hub',
    name: '个人知识、订阅与资产中心',
    category: 'personal',
    version: '1.0.0',
    description: '书影音笔记、订阅固定支出与数码设备资产集中管理。',
    relationChain: ['书影音与深度笔记', '订阅与固定支出', '数码设备与个人资产'],
    tableCount: 3,
    totalFieldCount: 27,
    totalSampleRecordCount: 13,
    viewTypes: ['gallery', 'kanban', 'grid', 'calendar'],
    tables: [
      {
        key: 'library',
        displayName: '书影音与深度笔记',
        fieldCount: 9,
        fieldSummaries: [
          { displayName: '作品名称', fieldType: 'short_text' },
          { displayName: '封面图', fieldType: 'attachment' }
        ],
        views: [
          { displayName: '封面画廊', viewType: 'gallery', isDefault: true },
          { displayName: '进度看板', viewType: 'kanban', isDefault: false }
        ],
        sampleRecordCount: 4
      }
    ]
  }
]

export function findTemplateFixture(id: string): StarterTemplateSummary {
  const template = STARTER_TEMPLATE_SUMMARIES_FIXTURE.find((candidate) => candidate.id === id)
  if (!template) {
    throw new Error(`Missing template fixture: ${id}`)
  }
  return template
}
