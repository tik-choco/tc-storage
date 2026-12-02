import { resolveLocale } from '@tik-choco/mistvault'

const en = {
  description: 'Back up your folder tree, folder keys and file contents up to 32 MiB each. Use the same code in other TC apps. Changes apply immediately.',
  invalid: 'Invalid TC Storage vault checkpoint',
  invalidPart: 'Invalid file content or checksum',
  missing: 'File content is unavailable',
  missingKey: 'A folder key is missing for the restored file',
  persistKeys: 'Could not save folder keys on this device',
  persistWorkspace: 'Could not save the workspace on this device',
  collision: 'The distributed vault room must differ from the home, joined and shared folder rooms.',
}
const messages = {
  en,
  ja: {
    description: 'フォルダー構成、フォルダーキー、各32 MiBまでのファイル内容をバックアップします。他のTCアプリと同じコードを使えます。変更はすぐに反映されます。',
    invalid: 'TC Storageの保管庫データが無効です', invalidPart: 'ファイル内容またはチェックサムが無効です',
    missing: 'ファイル内容を取得できません', missingKey: '復元したファイルのフォルダーキーが見つかりません',
    persistKeys: 'この端末にフォルダーキーを保存できませんでした', persistWorkspace: 'この端末にワークスペースを保存できませんでした',
    collision: '分散保管庫には、ホーム、参加済み、共有フォルダーの各ルームとは異なるルームを指定してください。',
  },
  'zh-CN': {
    description: '备份文件夹结构、文件夹密钥和每个不超过 32 MiB 的文件内容。其他 TC 应用也可使用同一代码。更改立即生效。',
    invalid: 'TC Storage 保管库数据无效', invalidPart: '文件内容或校验和无效', missing: '文件内容不可用',
    missingKey: '缺少恢复文件所需的文件夹密钥', persistKeys: '无法在此设备上保存文件夹密钥', persistWorkspace: '无法在此设备上保存工作区',
    collision: '分布式保管库房间必须与主房间、已加入的房间和共享文件夹房间不同。',
  },
  'zh-TW': {
    description: '備份資料夾結構、資料夾金鑰及每個不超過 32 MiB 的檔案內容。其他 TC 應用程式也可使用同一組代碼。變更立即生效。',
    invalid: 'TC Storage 保管庫資料無效', invalidPart: '檔案內容或校驗碼無效', missing: '無法取得檔案內容',
    missingKey: '缺少還原檔案所需的資料夾金鑰', persistKeys: '無法在此裝置上儲存資料夾金鑰', persistWorkspace: '無法在此裝置上儲存工作區',
    collision: '分散式保管庫房間必須與主房間、已加入的房間及共用資料夾房間不同。',
  },
} satisfies Record<ReturnType<typeof resolveLocale>, typeof en>
export const vaultText = (locale = resolveLocale()) => messages[locale]
