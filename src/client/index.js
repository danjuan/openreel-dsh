import html from './editor.html'
import { createPlugin, packageName } from './plugin.js'

window.__ModuleLoader__.load({
  id: packageName,
  factory(require) {
    return createPlugin(require('react'), html)
  },
})
