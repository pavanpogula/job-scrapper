/**
 * @file JobFiltersBar.tsx
 * @summary Top search and filter pills bar with mobile drawer support
 * @tags Frontend, Filters, UI, Country
 */

import React, { useState, useEffect } from 'react';
import {
  Box,
  TextField,
  InputAdornment,
  IconButton,
  Button,
  Chip,
  Menu,
  MenuItem,
  Stack,
  Drawer,
  Typography,
  Divider,
  Select,
  FormControl,
  InputLabel,
  Badge,
  Checkbox,
  ListItemText,
  useTheme,
  useMediaQuery,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import ClearIcon from '@mui/icons-material/Clear';
import TuneIcon from '@mui/icons-material/Tune';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import CheckIcon from '@mui/icons-material/Check';
import {
  JobsQueryParams,
  WorkplaceType,
  EmploymentType,
  FacetsData,
  FILTER_SOURCES,
  EXPERIENCE_BUCKETS,
  CLEARANCE_FILTERS,
  type ExperienceBucket,
  type ClearanceFilter,
} from '../../types/api';
import {
  formatCountryOption,
  formatWorkplace,
  formatEmployment,
  SOURCE_LABELS,
  resolveJobSource,
  EXPERIENCE_LABELS,
  CLEARANCE_LABELS,
} from '../../lib/labels';

const UNKNOWN_COUNTRY_VALUE = '__unknown_country__';
const UNKNOWN_COUNTRY_HELPER = 'These jobs appear under All Countries only.';

/**
 * @summary Renders a disabled informational MenuItem showing the count of jobs without an identified country when non-zero
 * @tags Frontend, Filters, Country, Facets
 */
function renderUnknownCountryMenuItem(unknownCountry: number): React.ReactNode {
  if (unknownCountry <= 0) {
    return null;
  }

  return (
    <MenuItem
      key={UNKNOWN_COUNTRY_VALUE}
      value={UNKNOWN_COUNTRY_VALUE}
      disabled
      title={UNKNOWN_COUNTRY_HELPER}
      sx={{
        '&.Mui-disabled': { opacity: 1 },
        flexDirection: 'column',
        alignItems: 'flex-start',
        borderTop: '1px solid',
        borderColor: 'divider',
        mt: 0.5,
        pt: 1,
        pb: 0.75,
        cursor: 'default',
      }}
    >
      <Typography
        component="span"
        variant="body2"
        sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}
      >
        {`Country not identified: ${unknownCountry.toLocaleString()}`}
      </Typography>
      <Typography component="span" variant="caption" sx={{ color: 'text.secondary' }}>
        {UNKNOWN_COUNTRY_HELPER}
      </Typography>
    </MenuItem>
  );
}

export interface JobFiltersBarProps {
  filters: JobsQueryParams;
  facets?: FacetsData;
  onUpdateFilters: (updates: Partial<JobsQueryParams>) => void;
  onClearFilters: () => void;
}

export const JobFiltersBar: React.FC<JobFiltersBarProps> = ({
  filters,
  facets,
  onUpdateFilters,
  onClearFilters,
}) => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));

  // Local state for search text input
  const [searchTerm, setSearchTerm] = useState(filters.search || '');

  // Keep input in sync with incoming filters (e.g. Back button or external change)
  useEffect(() => {
    setSearchTerm(filters.search || '');
  }, [filters.search]);

  // Drawer state for mobile
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Menu anchor states for desktop filter pills
  const [sourceAnchor, setSourceAnchor] = useState<null | HTMLElement>(null);
  const [dateAnchor, setDateAnchor] = useState<null | HTMLElement>(null);
  const [workplaceAnchor, setWorkplaceAnchor] = useState<null | HTMLElement>(null);
  const [employmentAnchor, setEmploymentAnchor] = useState<null | HTMLElement>(null);
  const [experienceAnchor, setExperienceAnchor] = useState<null | HTMLElement>(null);
  const [clearanceAnchor, setClearanceAnchor] = useState<null | HTMLElement>(null);
  const [sortAnchor, setSortAnchor] = useState<null | HTMLElement>(null);

  const selectedExperience: ExperienceBucket[] = EXPERIENCE_BUCKETS.filter((bucket) =>
    (filters.experience ?? []).includes(bucket)
  );
  const selectedClearance: ClearanceFilter | '' = filters.clearance || '';
  const unknownCountryCount = facets?.unknownCountry ?? 0;

  const handleCountryChange = (value: string) => {
    if (value === UNKNOWN_COUNTRY_VALUE) return;
    onUpdateFilters({ country: value, page: 1 });
  };

  const handleSearchSubmit = () => {
    const trimmed = searchTerm.trim();
    onUpdateFilters({ search: trimmed, page: 1 });
  };

  const handleClearSearch = () => {
    setSearchTerm('');
    onUpdateFilters({ search: '', page: 1 });
  };

  // Active filter count (excluding default page/pageSize/publishedAt desc sort)
  const activeFilterCount = [
    Boolean(filters.source),
    Boolean(filters.country),
    Boolean(filters.workplaceType),
    Boolean(filters.employmentType),
    selectedExperience.length > 0,
    Boolean(selectedClearance),
    Boolean(filters.postedWithin),
    Boolean(filters.isRemote),
    Boolean(filters.hasSalary),
    Boolean(filters.company),
    Boolean(filters.sortBy && filters.sortBy !== 'publishedAt'),
  ].filter(Boolean).length;

  return (
    <Box sx={{ mb: 3 }}>
      {/* Primary Search & Country Row */}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr auto', md: '1fr 240px auto' },
          gap: 1.5,
          alignItems: 'center',
          mb: 1.5,
        }}
      >
        <TextField
          fullWidth
          size="small"
          placeholder="Search by job title, company or location (all words must match)"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              handleSearchSubmit();
            }
          }}
          slotProps={{
            htmlInput: {
              'aria-label': 'Search jobs by title, company or location',
            },
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" sx={{ color: 'text.secondary' }} />
                </InputAdornment>
              ),
              endAdornment: searchTerm ? (
                <InputAdornment position="end">
                  <IconButton
                    size="small"
                    aria-label="Clear search input"
                    onClick={handleClearSearch}
                  >
                    <ClearIcon fontSize="small" />
                  </IconButton>
                </InputAdornment>
              ) : null,
            },
          }}
        />

        {/* Country Selector (Desktop) */}
        {!isMobile && (
          <FormControl size="small" fullWidth>
            <InputLabel id="country-select-label">Country</InputLabel>
            <Select
              labelId="country-select-label"
              id="country-select"
              value={filters.country || ''}
              label="Country"
              onChange={(e) => handleCountryChange(e.target.value)}
            >
              <MenuItem value="">
                <em>All Countries</em>
              </MenuItem>
              {facets?.countries.map((c) => (
                <MenuItem key={c.value} value={c.value}>
                  {formatCountryOption(c.value)}
                </MenuItem>
              ))}
              {renderUnknownCountryMenuItem(unknownCountryCount)}
            </Select>
          </FormControl>
        )}

        {/* Desktop Search Button */}
        {!isMobile && (
          <Button
            variant="contained"
            color="primary"
            size="small"
            onClick={handleSearchSubmit}
            sx={{ height: 40, px: 3, fontWeight: 700 }}
          >
            Search
          </Button>
        )}

        {/* Mobile Filter Drawer Trigger */}
        {isMobile && (
          <IconButton
            color="primary"
            aria-label="Open filter options"
            onClick={() => setDrawerOpen(true)}
            sx={{
              border: '1px solid',
              borderColor: 'divider',
              borderRadius: 1.5,
              height: 40,
              width: 40,
            }}
          >
            <Badge badgeContent={activeFilterCount} color="primary">
              <TuneIcon fontSize="small" />
            </Badge>
          </IconButton>
        )}
      </Box>

      {/* Desktop Filter Pills */}
      {!isMobile && (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
          {/* Posted-or-updated pill: postedWithin filters on COALESCE(lastUpdatedAt, publishedAt), i.e. first seen, posted, or last detected change */}
          <Chip
            label={
              filters.postedWithin === '1d'
                ? 'Posted or updated: past 24h'
                : filters.postedWithin === '7d'
                ? 'Posted or updated: past week'
                : filters.postedWithin === '30d'
                ? 'Posted or updated: past month'
                : 'Posted or updated'
            }
            onClick={(e) => setDateAnchor(e.currentTarget)}
            onDelete={filters.postedWithin ? () => onUpdateFilters({ postedWithin: undefined, page: 1 }) : undefined}
            deleteIcon={<ClearIcon fontSize="small" />}
            color={filters.postedWithin ? 'primary' : 'default'}
            variant={filters.postedWithin ? 'filled' : 'outlined'}
            icon={<ArrowDropDownIcon />}
            sx={{ fontWeight: 600, fontSize: '0.8rem' }}
          />
          <Menu
            anchorEl={dateAnchor}
            open={Boolean(dateAnchor)}
            onClose={() => setDateAnchor(null)}
          >
            <MenuItem
              selected={!filters.postedWithin}
              onClick={() => {
                onUpdateFilters({ postedWithin: undefined, page: 1 });
                setDateAnchor(null);
              }}
            >
              Any time
            </MenuItem>
            <MenuItem
              selected={filters.postedWithin === '1d'}
              onClick={() => {
                onUpdateFilters({ postedWithin: '1d', page: 1 });
                setDateAnchor(null);
              }}
            >
              Past 24 hours
            </MenuItem>
            <MenuItem
              selected={filters.postedWithin === '7d'}
              onClick={() => {
                onUpdateFilters({ postedWithin: '7d', page: 1 });
                setDateAnchor(null);
              }}
            >
              Past week
            </MenuItem>
            <MenuItem
              selected={filters.postedWithin === '30d'}
              onClick={() => {
                onUpdateFilters({ postedWithin: '30d', page: 1 });
                setDateAnchor(null);
              }}
            >
              Past month
            </MenuItem>
          </Menu>

          {/* Workplace Pill */}
          <Chip
            label={filters.workplaceType ? formatWorkplace(filters.workplaceType) : 'Workplace'}
            onClick={(e) => setWorkplaceAnchor(e.currentTarget)}
            onDelete={filters.workplaceType ? () => onUpdateFilters({ workplaceType: '', page: 1 }) : undefined}
            deleteIcon={<ClearIcon fontSize="small" />}
            color={filters.workplaceType ? 'primary' : 'default'}
            variant={filters.workplaceType ? 'filled' : 'outlined'}
            icon={<ArrowDropDownIcon />}
            sx={{ fontWeight: 600, fontSize: '0.8rem' }}
          />
          <Menu
            anchorEl={workplaceAnchor}
            open={Boolean(workplaceAnchor)}
            onClose={() => setWorkplaceAnchor(null)}
          >
            <MenuItem
              selected={!filters.workplaceType}
              onClick={() => {
                onUpdateFilters({ workplaceType: '', page: 1 });
                setWorkplaceAnchor(null);
              }}
            >
              All Workplace Types
            </MenuItem>
            <MenuItem
              selected={filters.workplaceType === 'Remote'}
              onClick={() => {
                onUpdateFilters({ workplaceType: 'Remote', page: 1 });
                setWorkplaceAnchor(null);
              }}
            >
              Remote
            </MenuItem>
            <MenuItem
              selected={filters.workplaceType === 'OnSite'}
              onClick={() => {
                onUpdateFilters({ workplaceType: 'OnSite', page: 1 });
                setWorkplaceAnchor(null);
              }}
            >
              On-site
            </MenuItem>
            <MenuItem
              selected={filters.workplaceType === 'Hybrid'}
              onClick={() => {
                onUpdateFilters({ workplaceType: 'Hybrid', page: 1 });
                setWorkplaceAnchor(null);
              }}
            >
              Hybrid
            </MenuItem>
          </Menu>

          {/* Employment Pill */}
          <Chip
            label={filters.employmentType ? formatEmployment(filters.employmentType) : 'Employment'}
            onClick={(e) => setEmploymentAnchor(e.currentTarget)}
            onDelete={filters.employmentType ? () => onUpdateFilters({ employmentType: '', page: 1 }) : undefined}
            deleteIcon={<ClearIcon fontSize="small" />}
            color={filters.employmentType ? 'primary' : 'default'}
            variant={filters.employmentType ? 'filled' : 'outlined'}
            icon={<ArrowDropDownIcon />}
            sx={{ fontWeight: 600, fontSize: '0.8rem' }}
          />
          <Menu
            anchorEl={employmentAnchor}
            open={Boolean(employmentAnchor)}
            onClose={() => setEmploymentAnchor(null)}
          >
            <MenuItem
              selected={!filters.employmentType}
              onClick={() => {
                onUpdateFilters({ employmentType: '', page: 1 });
                setEmploymentAnchor(null);
              }}
            >
              All Employment Types
            </MenuItem>
            <MenuItem
              selected={filters.employmentType === 'FullTime'}
              onClick={() => {
                onUpdateFilters({ employmentType: 'FullTime', page: 1 });
                setEmploymentAnchor(null);
              }}
            >
              Full-time
            </MenuItem>
            <MenuItem
              selected={filters.employmentType === 'PartTime'}
              onClick={() => {
                onUpdateFilters({ employmentType: 'PartTime', page: 1 });
                setEmploymentAnchor(null);
              }}
            >
              Part-time
            </MenuItem>
            <MenuItem
              selected={filters.employmentType === 'Contract'}
              onClick={() => {
                onUpdateFilters({ employmentType: 'Contract', page: 1 });
                setEmploymentAnchor(null);
              }}
            >
              Contract
            </MenuItem>
            <MenuItem
              selected={filters.employmentType === 'Intern'}
              onClick={() => {
                onUpdateFilters({ employmentType: 'Intern', page: 1 });
                setEmploymentAnchor(null);
              }}
            >
              Internship
            </MenuItem>
          </Menu>

          {/* Experience Pill (multi-select) */}
          <Chip
            label={
              selectedExperience.length === 0
                ? 'Experience'
                : selectedExperience.length === 1
                ? `Experience: ${EXPERIENCE_LABELS[selectedExperience[0]]}`
                : `Experience: ${selectedExperience.length} selected`
            }
            onClick={(e) => setExperienceAnchor(e.currentTarget)}
            onDelete={
              selectedExperience.length > 0
                ? () => onUpdateFilters({ experience: [], page: 1 })
                : undefined
            }
            deleteIcon={<ClearIcon fontSize="small" />}
            color={selectedExperience.length > 0 ? 'primary' : 'default'}
            variant={selectedExperience.length > 0 ? 'filled' : 'outlined'}
            icon={<ArrowDropDownIcon />}
            sx={{ fontWeight: 600, fontSize: '0.8rem' }}
          />
          <Menu
            anchorEl={experienceAnchor}
            open={Boolean(experienceAnchor)}
            onClose={() => setExperienceAnchor(null)}
            slotProps={{ list: { 'aria-label': 'Experience' } }}
          >
            {EXPERIENCE_BUCKETS.map((bucket) => {
              const label = EXPERIENCE_LABELS[bucket];
              const count = facets?.experience?.[bucket];
              const checked = selectedExperience.includes(bucket);
              const ariaLabel =
                typeof count === 'number' ? `${label}, ${count.toLocaleString()} jobs` : label;

              return (
                <MenuItem
                  key={bucket}
                  role="menuitemcheckbox"
                  aria-checked={checked}
                  aria-label={ariaLabel}
                  onClick={() => {
                    const nextSet = new Set(selectedExperience);
                    if (checked) {
                      nextSet.delete(bucket);
                    } else {
                      nextSet.add(bucket);
                    }
                    const next = EXPERIENCE_BUCKETS.filter((b) => nextSet.has(b));
                    onUpdateFilters({ experience: next, page: 1 });
                  }}
                >
                  <Checkbox
                    size="small"
                    checked={checked}
                    disableRipple
                    slotProps={{ input: { 'aria-hidden': true, tabIndex: -1 } }}
                    sx={{ p: 0, mr: 1 }}
                  />
                  <Box component="span" sx={{ flex: 1, mr: 2 }}>
                    {label}
                  </Box>
                  {typeof count === 'number' && (
                    <Typography
                      component="span"
                      variant="caption"
                      sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}
                    >
                      {count.toLocaleString()}
                    </Typography>
                  )}
                </MenuItem>
              );
            })}
          </Menu>

          {/* Security clearance Pill (single-select) */}
          <Chip
            label={
              selectedClearance
                ? `Clearance: ${CLEARANCE_LABELS[selectedClearance]}`
                : 'Security clearance'
            }
            onClick={(e) => setClearanceAnchor(e.currentTarget)}
            onDelete={
              selectedClearance
                ? () => onUpdateFilters({ clearance: '', page: 1 })
                : undefined
            }
            deleteIcon={<ClearIcon fontSize="small" />}
            color={selectedClearance ? 'primary' : 'default'}
            variant={selectedClearance ? 'filled' : 'outlined'}
            icon={<ArrowDropDownIcon />}
            sx={{ fontWeight: 600, fontSize: '0.8rem' }}
          />
          <Menu
            anchorEl={clearanceAnchor}
            open={Boolean(clearanceAnchor)}
            onClose={() => setClearanceAnchor(null)}
            slotProps={{ list: { 'aria-label': 'Security clearance' } }}
          >
            {(['', ...CLEARANCE_FILTERS] as const).map((option) => {
              const label = CLEARANCE_LABELS[option];
              const count = option ? facets?.clearance?.[option] : undefined;
              const ariaLabel =
                option && typeof count === 'number'
                  ? `${label}, ${count.toLocaleString()} jobs`
                  : label;

              return (
                <MenuItem
                  key={option || 'any'}
                  selected={selectedClearance === option}
                  aria-label={ariaLabel}
                  onClick={() => {
                    onUpdateFilters({ clearance: option, page: 1 });
                    setClearanceAnchor(null);
                  }}
                >
                  <Box component="span" sx={{ flex: 1, mr: typeof count === 'number' ? 2 : 0 }}>
                    {label}
                  </Box>
                  {typeof count === 'number' && (
                    <Typography
                      component="span"
                      variant="caption"
                      sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}
                    >
                      {count.toLocaleString()}
                    </Typography>
                  )}
                </MenuItem>
              );
            })}
          </Menu>

          {/* Source Pill */}
          <Chip
            label={(() => {
              const key = resolveJobSource(filters.source);
              return key ? `Source: ${SOURCE_LABELS[key]}` : 'Source';
            })()}
            onClick={(e) => setSourceAnchor(e.currentTarget)}
            onDelete={filters.source ? () => onUpdateFilters({ source: '', page: 1 }) : undefined}
            deleteIcon={<ClearIcon fontSize="small" />}
            color={filters.source ? 'primary' : 'default'}
            variant={filters.source ? 'filled' : 'outlined'}
            icon={<ArrowDropDownIcon />}
            sx={{ fontWeight: 600, fontSize: '0.8rem' }}
          />
          <Menu
            anchorEl={sourceAnchor}
            open={Boolean(sourceAnchor)}
            onClose={() => setSourceAnchor(null)}
          >
            <MenuItem
              selected={!filters.source}
              onClick={() => {
                onUpdateFilters({ source: '', page: 1 });
                setSourceAnchor(null);
              }}
            >
              All Sources
            </MenuItem>
            {FILTER_SOURCES.map((src) => (
              <MenuItem
                key={src}
                selected={filters.source === src}
                onClick={() => {
                  onUpdateFilters({ source: src, page: 1 });
                  setSourceAnchor(null);
                }}
              >
                {SOURCE_LABELS[src]}
              </MenuItem>
            ))}
          </Menu>

          {/* Salary Pill */}
          <Chip
            label="Has salary"
            onClick={() => onUpdateFilters({ hasSalary: !filters.hasSalary, page: 1 })}
            color={filters.hasSalary ? 'primary' : 'default'}
            variant={filters.hasSalary ? 'filled' : 'outlined'}
            icon={filters.hasSalary ? <CheckIcon fontSize="small" /> : undefined}
            sx={{ fontWeight: 600, fontSize: '0.8rem' }}
          />

          {/* Remote Only Pill */}
          <Chip
            label="Remote only"
            onClick={() => onUpdateFilters({ isRemote: !filters.isRemote, page: 1 })}
            color={filters.isRemote ? 'primary' : 'default'}
            variant={filters.isRemote ? 'filled' : 'outlined'}
            icon={filters.isRemote ? <CheckIcon fontSize="small" /> : undefined}
            sx={{ fontWeight: 600, fontSize: '0.8rem' }}
          />

          {/* Company Filter Pill (if deep linked via ?company=) */}
          {filters.company && (
            <Chip
              label={`Company: ${filters.company}`}
              onDelete={() => onUpdateFilters({ company: '', page: 1 })}
              color="primary"
              variant="filled"
              sx={{ fontWeight: 600, fontSize: '0.8rem' }}
            />
          )}

          {/* Sort Pill */}
          <Chip
            label={`Sort: ${filters.sortBy === 'salary' ? 'Salary' : filters.sortBy === 'company' ? 'Company' : 'Date'}`}
            onClick={(e) => setSortAnchor(e.currentTarget)}
            variant="outlined"
            icon={<ArrowDropDownIcon />}
            sx={{ fontWeight: 600, fontSize: '0.8rem' }}
          />
          <Menu
            anchorEl={sortAnchor}
            open={Boolean(sortAnchor)}
            onClose={() => setSortAnchor(null)}
          >
            <MenuItem
              selected={!filters.sortBy || filters.sortBy === 'publishedAt'}
              onClick={() => {
                onUpdateFilters({ sortBy: 'publishedAt', sortOrder: 'desc', page: 1 });
                setSortAnchor(null);
              }}
            >
              Most recent (default)
            </MenuItem>
            <MenuItem
              selected={filters.sortBy === 'salary'}
              onClick={() => {
                onUpdateFilters({ sortBy: 'salary', sortOrder: 'desc', page: 1 });
                setSortAnchor(null);
              }}
            >
              Highest salary
            </MenuItem>
            <MenuItem
              selected={filters.sortBy === 'company'}
              onClick={() => {
                onUpdateFilters({ sortBy: 'company', sortOrder: 'asc', page: 1 });
                setSortAnchor(null);
              }}
            >
              Company (A–Z)
            </MenuItem>
          </Menu>

          {/* Clear Filters Button */}
          {activeFilterCount > 0 && (
            <Button
              size="small"
              onClick={onClearFilters}
              sx={{
                fontSize: '0.8rem',
                textTransform: 'none',
                color: 'text.secondary',
                ml: 1,
              }}
            >
              Clear all
            </Button>
          )}
        </Stack>
      )}

      {/* Mobile Filters Drawer */}
      <Drawer
        anchor="bottom"
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        slotProps={{
          paper: {
            sx: {
              borderTopLeftRadius: 16,
              borderTopRightRadius: 16,
              p: 3,
              maxHeight: '80vh',
            },
          },
        }}
      >
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
          <Typography variant="h6" sx={{ fontWeight: 700 }}>
            Filter Postings
          </Typography>
          <IconButton size="small" onClick={() => setDrawerOpen(false)} aria-label="Close filters">
            <ClearIcon fontSize="small" />
          </IconButton>
        </Box>

        <Divider sx={{ mb: 2.5 }} />

        <Stack spacing={2.5}>
          <FormControl size="small" fullWidth>
            <InputLabel id="mobile-country-select-label">Country</InputLabel>
            <Select
              labelId="mobile-country-select-label"
              value={filters.country || ''}
              label="Country"
              onChange={(e) => handleCountryChange(e.target.value)}
            >
              <MenuItem value="">
                <em>All Countries</em>
              </MenuItem>
              {facets?.countries.map((c) => (
                <MenuItem key={c.value} value={c.value}>
                  {formatCountryOption(c.value)}
                </MenuItem>
              ))}
              {renderUnknownCountryMenuItem(unknownCountryCount)}
            </Select>
          </FormControl>

          <FormControl size="small" fullWidth>
            <InputLabel id="mobile-source-label">Source</InputLabel>
            <Select
              labelId="mobile-source-label"
              value={filters.source || ''}
              label="Source"
              onChange={(e) =>
                onUpdateFilters({
                  source: (e.target.value as (typeof FILTER_SOURCES)[number] | '') || '',
                  page: 1,
                })
              }
            >
              <MenuItem value="">All Sources</MenuItem>
              {FILTER_SOURCES.map((src) => (
                <MenuItem key={src} value={src}>
                  {SOURCE_LABELS[src]}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <FormControl size="small" fullWidth>
            <InputLabel id="mobile-date-label">Posted or updated</InputLabel>
            <Select
              labelId="mobile-date-label"
              value={filters.postedWithin || ''}
              label="Posted or updated"
              onChange={(e) =>
                onUpdateFilters({
                  postedWithin: (e.target.value as '1d' | '7d' | '30d') || undefined,
                  page: 1,
                })
              }
            >
              <MenuItem value="">Any time</MenuItem>
              <MenuItem value="1d">Past 24 hours</MenuItem>
              <MenuItem value="7d">Past week</MenuItem>
              <MenuItem value="30d">Past month</MenuItem>
            </Select>
          </FormControl>

          <FormControl size="small" fullWidth>
            <InputLabel id="mobile-workplace-label">Workplace</InputLabel>
            <Select
              labelId="mobile-workplace-label"
              value={filters.workplaceType || ''}
              label="Workplace"
              onChange={(e) =>
                onUpdateFilters({
                  workplaceType: e.target.value as WorkplaceType | '',
                  page: 1,
                })
              }
            >
              <MenuItem value="">All Workplace Types</MenuItem>
              <MenuItem value="Remote">Remote</MenuItem>
              <MenuItem value="OnSite">On-site</MenuItem>
              <MenuItem value="Hybrid">Hybrid</MenuItem>
            </Select>
          </FormControl>

          <FormControl size="small" fullWidth>
            <InputLabel id="mobile-employment-label">Employment Type</InputLabel>
            <Select
              labelId="mobile-employment-label"
              value={filters.employmentType || ''}
              label="Employment Type"
              onChange={(e) =>
                onUpdateFilters({
                  employmentType: e.target.value as EmploymentType | '',
                  page: 1,
                })
              }
            >
              <MenuItem value="">All Employment Types</MenuItem>
              <MenuItem value="FullTime">Full-time</MenuItem>
              <MenuItem value="PartTime">Part-time</MenuItem>
              <MenuItem value="Contract">Contract</MenuItem>
              <MenuItem value="Intern">Internship</MenuItem>
            </Select>
          </FormControl>

          <FormControl size="small" fullWidth>
            <InputLabel id="mobile-experience-label">Experience</InputLabel>
            <Select<ExperienceBucket[]>
              multiple
              labelId="mobile-experience-label"
              value={selectedExperience}
              label="Experience"
              renderValue={(selected) =>
                selected.map((bucket) => EXPERIENCE_LABELS[bucket]).join(', ')
              }
              onChange={(e) => {
                const raw = e.target.value;
                const chosen = Array.isArray(raw) ? raw : raw.split(',');
                const next = EXPERIENCE_BUCKETS.filter((bucket) => chosen.includes(bucket));
                onUpdateFilters({ experience: next, page: 1 });
              }}
            >
              {EXPERIENCE_BUCKETS.map((bucket) => {
                const count = facets?.experience?.[bucket];
                return (
                  <MenuItem key={bucket} value={bucket}>
                    <Checkbox checked={selectedExperience.includes(bucket)} size="small" />
                    <ListItemText
                      primary={EXPERIENCE_LABELS[bucket]}
                      secondary={typeof count === 'number' ? count.toLocaleString() : undefined}
                    />
                  </MenuItem>
                );
              })}
            </Select>
          </FormControl>

          <FormControl size="small" fullWidth>
            <InputLabel id="mobile-clearance-label">Security clearance</InputLabel>
            <Select
              labelId="mobile-clearance-label"
              value={selectedClearance}
              label="Security clearance"
              onChange={(e) =>
                onUpdateFilters({
                  clearance: e.target.value as ClearanceFilter | '',
                  page: 1,
                })
              }
            >
              {(['', ...CLEARANCE_FILTERS] as const).map((option) => (
                <MenuItem key={option || 'any'} value={option}>
                  {CLEARANCE_LABELS[option]}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <Stack direction="row" spacing={1}>
            <Chip
              label="Has salary"
              onClick={() => onUpdateFilters({ hasSalary: !filters.hasSalary, page: 1 })}
              color={filters.hasSalary ? 'primary' : 'default'}
              variant={filters.hasSalary ? 'filled' : 'outlined'}
            />
            <Chip
              label="Remote only"
              onClick={() => onUpdateFilters({ isRemote: !filters.isRemote, page: 1 })}
              color={filters.isRemote ? 'primary' : 'default'}
              variant={filters.isRemote ? 'filled' : 'outlined'}
            />
          </Stack>

          <Box sx={{ display: 'flex', gap: 1.5, pt: 2 }}>
            <Button
              variant="outlined"
              fullWidth
              onClick={() => {
                onClearFilters();
                setDrawerOpen(false);
              }}
            >
              Clear All
            </Button>
            <Button
              variant="contained"
              fullWidth
              onClick={() => setDrawerOpen(false)}
            >
              Apply Filters
            </Button>
          </Box>
        </Stack>
      </Drawer>
    </Box>
  );
};

export default JobFiltersBar;
