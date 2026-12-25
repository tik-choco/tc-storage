import { resolveLocale } from '@tik-choco/mistvault'

const en = {
  title: 'Trash', empty: 'Trash is empty', restore: 'Restore', purge: 'Delete forever', purgeAll: 'Empty trash', confirm: 'Delete?', cancel: 'Cancel', close: 'Close',
  days: (days: number) => `${days} days left`, files: (count: number) => `${count} files`,
  restored: (name: string) => `Restored ${name}`, cannotRestore: 'This item is no longer in the trash', restoredFolder: 'Restored',
}
const messages = {
  en,
  ja: {
    title: 'ゴミ箱', empty: 'ゴミ箱は空です', restore: '元に戻す', purge: '完全に削除', purgeAll: 'すべて削除', confirm: '削除する', cancel: 'やめる', close: '閉じる',
    days: (days: number) => `あと${days}日`, files: (count: number) => `${count}件`,
    restored: (name: string) => `${name} を元に戻しました`, cannotRestore: 'この項目はもうゴミ箱にありません', restoredFolder: '復元',
  },
  'zh-CN': {
    title: '回收站', empty: '回收站为空', restore: '还原', purge: '永久删除', purgeAll: '清空回收站', confirm: '删除', cancel: '取消', close: '关闭',
    days: (days: number) => `剩余 ${days} 天`, files: (count: number) => `${count} 个文件`,
    restored: (name: string) => `已还原 ${name}`, cannotRestore: '该项目已不在回收站中', restoredFolder: '已还原',
  },
  'zh-TW': {
    title: '資源回收筒', empty: '資源回收筒是空的', restore: '還原', purge: '永久刪除', purgeAll: '清空資源回收筒', confirm: '刪除', cancel: '取消', close: '關閉',
    days: (days: number) => `剩餘 ${days} 天`, files: (count: number) => `${count} 個檔案`,
    restored: (name: string) => `已還原 ${name}`, cannotRestore: '該項目已不在資源回收筒中', restoredFolder: '已還原',
  },
} satisfies Record<ReturnType<typeof resolveLocale>, typeof en>

export const trashText = (locale = resolveLocale()) => messages[locale]
