// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import type { NamedView } from '@shared/catalog/catalog-types'
import WorkspaceHeader from './WorkspaceHeader.vue'

const ButtonStub = { template: '<button><slot /></button>' }
const ViewTabsStub = { template: '<div class="view-tabs-stub" />' }

describe('WorkspaceHeader', () => {
  it('renders primary actions without duplicating the titlebar inspector toggle', () => {
    const wrapper = mount(WorkspaceHeader, {
      props: {
        baseName: 'Base',
        tableName: '联系人',
        recordCount: 3,
        loading: false,
        views: [],
        activeViewId: null
      },
      global: {
        components: {
          'a-button': ButtonStub,
          AButton: ButtonStub,
          ViewTabs: ViewTabsStub
        }
      }
    })

    expect(wrapper.text()).toContain('+ 字段')
    expect(wrapper.text()).toContain('+ 新建')
    expect(wrapper.find('.inspector-toggle').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="切换右侧检查器面板"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="新增记录"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

const nowIso = '2026-01-01T00:00:00.000Z'
const namedView: NamedView = {
  viewId: 'view_1',
  baseId: 'base_1',
  tableId: 'tbl_1',
  displayName: '本周待处理',
  displayOrder: 0,
  isDefault: false,
  config: {
    filter: { kind: 'matchAll' },
    sorts: [],
    hiddenFieldIds: [],
    columnWidths: {}
  },
  createdAt: nowIso,
  updatedAt: nowIso
}

const ModalStub = defineComponent({
  name: 'AModal',
  props: { visible: Boolean },
  emits: ['update:visible', 'ok'],
  setup(props, { slots }) {
    return () =>
      props.visible
        ? h('div', { class: 'modal-stub', role: 'dialog' }, slots.default?.())
        : null
  }
})

const InputStub = defineComponent({
  name: 'AInput',
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue', 'press-enter'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        value: props.modelValue,
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value),
        onKeydown: (event: KeyboardEvent) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            emit('press-enter')
          }
        }
      })
  }
})

const HeaderDropdownStub = {
  name: 'ADropdown',
  emits: ['select', 'update:visible'],
  template: '<div class="stub-dropdown"><slot /><slot name="content" /></div>'
}

const HeaderDoptionStub = defineComponent({
  name: 'ADoption',
  props: {
    value: { type: String, default: '' },
    disabled: { type: Boolean, default: false }
  },
  setup(props, { slots }) {
    return () =>
      h(
        'div',
        {
          class: 'stub-doption',
          'data-value': props.value,
          'data-disabled': props.disabled ? 'true' : undefined
        },
        slots.default?.()
      )
  }
})

function mountHeaderWithViews(
  overrides: Record<string, unknown> = {},
  listeners: Record<string, unknown> = {}
) {
  return mount(WorkspaceHeader, {
    attachTo: document.body,
    attrs: listeners,
    props: {
      baseName: '产品',
      tableName: '任务',
      recordCount: 3,
      loading: false,
      views: [namedView],
      activeViewId: namedView.viewId,
      activeViewDirty: false,
      savingView: false,
      ...overrides
    },
    global: {
      components: {
        'a-button': ButtonStub,
        AButton: ButtonStub,
        'a-modal': ModalStub,
        AModal: ModalStub,
        'a-input': InputStub,
        AInput: InputStub,
        'a-dropdown': HeaderDropdownStub,
        ADropdown: HeaderDropdownStub,
        'a-doption': HeaderDoptionStub,
        ADoption: HeaderDoptionStub
      }
    }
  })
}

describe('WorkspaceHeader named view lifecycle', () => {
  it('marks the default view with a titled star', () => {
    const wrapper = mountHeaderWithViews({
      views: [{ ...namedView, isDefault: true }]
    })
    const mark = wrapper.find('.view-default-mark')
    expect(mark.exists()).toBe(true)
    expect(mark.attributes('title')).toBe('默认视图')
    wrapper.unmount()
  })

  it('shows the dirty dot and inline save/revert actions', async () => {
    const updateView = vi.fn()
    const revertView = vi.fn()
    const wrapper = mountHeaderWithViews(
      { activeViewDirty: true },
      { onUpdateView: updateView, onRevertView: revertView }
    )
    expect(wrapper.find('.view-dirty-dot').exists()).toBe(true)

    await wrapper.find('button[aria-label="保存当前视图修改"]').trigger('click')
    expect(updateView).toHaveBeenCalledTimes(1)
    await wrapper.find('button[aria-label="还原当前视图"]').trigger('click')
    expect(revertView).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('disables inline actions while a view save is in flight', () => {
    const wrapper = mountHeaderWithViews({
      activeViewDirty: true,
      savingView: true
    })
    expect(
      wrapper.find('button[aria-label="保存当前视图修改"]').attributes('disabled')
    ).toBeDefined()
    expect(
      wrapper.find('button[aria-label="还原当前视图"]').attributes('disabled')
    ).toBeDefined()
    wrapper.unmount()
  })

  it('opens rename from the menu and forwards the trimmed name', async () => {
    const renameView = vi.fn()
    const wrapper = mountHeaderWithViews({}, { onRenameView: renameView })
    const dropdown = wrapper.findAllComponents({ name: 'ADropdown' })[0]
    await dropdown?.vm.$emit('select', 'rename')
    const input = wrapper.find('.modal-stub input')
    expect(input.exists()).toBe(true)
    await input.setValue('  新视图  ')
    await input.trigger('keydown', { key: 'Enter' })
    expect(renameView).toHaveBeenCalledWith('view_1', '新视图')
    wrapper.unmount()
  })

  it('toggles the default flag from the menu in both directions', async () => {
    const setDefaultView = vi.fn()
    const wrapper = mountHeaderWithViews({}, { onSetDefaultView: setDefaultView })
    await wrapper
      .findAllComponents({ name: 'ADropdown' })[0]
      ?.vm.$emit('select', 'toggle-default')
    expect(setDefaultView).toHaveBeenLastCalledWith('view_1', true)

    await wrapper.setProps({ views: [{ ...namedView, isDefault: true }] })
    await wrapper
      .findAllComponents({ name: 'ADropdown' })[0]
      ?.vm.$emit('select', 'toggle-default')
    expect(setDefaultView).toHaveBeenLastCalledWith('view_1', false)
    wrapper.unmount()
  })

  it('deletes a view and can save-as a new one', async () => {
    const deleteView = vi.fn()
    const saveView = vi.fn()
    const wrapper = mountHeaderWithViews(
      {},
      { onDeleteView: deleteView, onSaveView: saveView }
    )
    const dropdown = wrapper.findAllComponents({ name: 'ADropdown' })[0]
    await dropdown?.vm.$emit('select', 'delete')
    expect(deleteView).toHaveBeenCalledWith('view_1')

    await dropdown?.vm.$emit('select', 'save-as')
    const input = wrapper.find('.modal-stub input')
    await input.setValue('另存视图')
    await input.trigger('keydown', { key: 'Enter' })
    expect(saveView).toHaveBeenCalledWith('另存视图')
    wrapper.unmount()
  })
})
