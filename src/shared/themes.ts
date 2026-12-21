export const themeIds = ['dark', 'glass', 'paper'] as const
export type ThemeId = (typeof themeIds)[number]
