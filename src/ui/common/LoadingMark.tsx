import { Loader } from '@mantine/core'

import { t as tr } from '../i18n'

// Stands in the middle of a page or viewer whose content is on its way; appears after a moment (loading-mark).
export function LoadingMark() {
  return (
    <div className="loading-mark" role="status" aria-busy="true" aria-label={tr('載入內容…')}>
      <Loader size="sm" />
    </div>
  )
}
