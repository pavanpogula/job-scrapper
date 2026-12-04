/**
 * @file quietBadgeSx.ts
 * @summary Shared MUI sx helper for subtle rectangular inline badges (SourceBadge and JobAttributeBadges)
 * @tags UI, Styling, Badge, Common
 */

import type { SxProps, Theme } from '@mui/material';

/**
 * @summary Returns subtle rectangular badge styles matching SourceBadge for light and dark themes
 */
export function quietBadgeSx(size: 'small' | 'medium'): SxProps<Theme> {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    px: size === 'small' ? 0.75 : 1,
    py: size === 'small' ? 0.25 : 0.5,
    borderRadius: '4px',
    fontSize: size === 'small' ? '0.7rem' : '0.75rem',
    fontWeight: 500,
    lineHeight: 1.2,
    color: 'text.secondary',
    bgcolor: (theme) =>
      theme.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.05)' : 'rgba(0, 0, 0, 0.04)',
    border: '1px solid',
    borderColor: 'divider',
    letterSpacing: '0.01em',
    userSelect: 'none',
  };
}
