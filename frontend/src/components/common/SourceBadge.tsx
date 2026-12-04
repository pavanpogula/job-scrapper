/**
 * @file SourceBadge.tsx
 * @summary Small, quiet indicator displaying the source ATS ("via Ashby" / "via Greenhouse" / "via Lever") without brand logos
 * @tags UI, ATS, Badge, ADR-0021, ADR-0022
 */

import React from 'react';
import { Box, type SxProps, type Theme } from '@mui/material';
import type { JobSource } from '../../types/api';
import { SOURCE_LABELS, resolveJobSource } from '../../lib/labels';
import { quietBadgeSx } from './quietBadgeSx';

export interface SourceBadgeProps {
  source?: JobSource | string | null;
  size?: 'small' | 'medium';
  sx?: SxProps<Theme>;
}

export const SourceBadge: React.FC<SourceBadgeProps> = ({ source, size = 'small', sx }) => {
  const resolvedKey = resolveJobSource(source) ?? 'ashby';
  const label = `via ${SOURCE_LABELS[resolvedKey]}`;

  return (
    <Box
      component="span"
      data-testid="source-badge"
      data-source={resolvedKey}
      sx={[quietBadgeSx(size), ...(Array.isArray(sx) ? sx : sx ? [sx] : [])]}
    >
      {label}
    </Box>
  );
};

export default SourceBadge;
