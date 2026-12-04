/**
 * @file JobAttributeBadges.tsx
 * @summary Renders quiet <N>+ yrs and Clearance required inline badges for job attributes when known
 * @tags UI, Badges, Experience, Clearance, Common
 */

import React from 'react';
import { Box } from '@mui/material';
import { CLEARANCE_BADGE_TEXT, formatExperienceChip } from '../../lib/labels';
import { quietBadgeSx } from './quietBadgeSx';

export interface JobAttributeBadgesProps {
  experienceMinYears?: number | null;
  clearanceRequired?: boolean | null;
  size?: 'small' | 'medium';
}

/**
 * @summary Renders years-of-experience chip then clearance badge when known; returns null when nothing to display
 */
export const JobAttributeBadges: React.FC<JobAttributeBadgesProps> = ({
  experienceMinYears,
  clearanceRequired,
  size = 'small',
}) => {
  const expText = formatExperienceChip(experienceMinYears);
  const showClearance = clearanceRequired === true;

  if (!expText && !showClearance) return null;

  return (
    <>
      {expText && (
        <Box component="span" data-testid="experience-chip" sx={quietBadgeSx(size)}>
          {expText}
        </Box>
      )}
      {showClearance && (
        <Box component="span" data-testid="clearance-badge" sx={quietBadgeSx(size)}>
          {CLEARANCE_BADGE_TEXT}
        </Box>
      )}
    </>
  );
};

export default JobAttributeBadges;
