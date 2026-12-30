import React from 'react';
import PageGuideButton from '@/components/guide/PageGuideButton.jsx';

export default function PageHeader({ eyebrow, title, description, actions, className = '' }) {
  return (
    <div data-guide="page" className={`flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-border/50 pb-6 mb-6 ${className}`}>
      {/* Min width keeps the title readable; a long action bar wraps instead of squeezing it. */}
      <div className="flex-1 min-w-0 sm:min-w-[16rem]">
        <div className="mb-1 flex flex-wrap items-center gap-x-3">
          {eyebrow && <p className="text-xs font-bold text-primary uppercase tracking-wider">{eyebrow}</p>}
          <PageGuideButton />
        </div>
        <h1 className="text-2xl sm:text-3xl font-bold text-foreground tracking-tight truncate font-display">
          {title}
        </h1>
        {description && (
          <p className="text-sm text-muted-foreground mt-1.5 max-w-2xl leading-relaxed">
            {description}
          </p>
        )}
      </div>
      
      {actions && (
        <div className="flex flex-wrap items-center sm:justify-end gap-3 min-w-0 mt-2 sm:mt-0">
          {actions}
        </div>
      )}
    </div>
  );
}