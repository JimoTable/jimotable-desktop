import { createApp } from 'vue'
import { createPinia } from 'pinia'
import {
  Alert,
  Button,
  DatePicker,
  Drawer,
  Dropdown,
  Input,
  Modal,
  Popconfirm,
  Popover,
  Select,
  Switch,
  Tabs,
  Tooltip
} from '@arco-design/web-vue'
import '@arco-design/web-vue/dist/arco.css'
import './styles/tokens.css'
import './styles/workspace-grid.css'
import { applyStartupTheme } from './appearance/document-theme'
import App from './App.vue'

applyStartupTheme()

const app = createApp(App)
app.use(createPinia())

// Register only the components the UI renders; app.use(ArcoVue) bundles the whole library.
for (const arcoComponent of [
  Alert,
  Button,
  DatePicker,
  Drawer,
  Dropdown,
  Input,
  Modal,
  Popconfirm,
  Popover,
  Select,
  Switch,
  Tabs,
  Tooltip
]) {
  app.use(arcoComponent)
}

app.mount('#app')
