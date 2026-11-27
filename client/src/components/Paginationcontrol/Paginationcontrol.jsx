import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import './Paginationcontrol.css';

/**
 * PaginationControl
 *
 * Renders the "‹ page/total ›" control that used to float over the video
 * grid. VideoGrid now reports its pagination state upward (via
 * VideoChat → StudyRoom) instead of rendering this itself, so it can live
 * inline in the bottom navbar next to ChatBox.
 *
 * `pagination` is whatever VideoGrid's onPaginationChange last reported:
 *   { visible, currentPage, totalPages, canGoPrev, canGoNext, goPrev, goNext }
 * or null before the grid has mounted. Renders nothing until there's
 * actually more than one page to navigate.
 */
const PaginationControl = ({ pagination }) => {
  if (!pagination?.visible) return null;

  const { currentPage, totalPages, canGoPrev, canGoNext, goPrev, goNext } = pagination;

  return (
    <div className="pg-inline" role="group" aria-label="Grid pages">
      <button
        className="pg-inline-btn"
        onClick={goPrev}
        disabled={!canGoPrev}
        aria-label="Previous page"
        title="Previous page"
      >
        <ChevronLeft size={13} strokeWidth={2.4} />
      </button>

      <span className="pg-inline-label">{currentPage + 1}/{totalPages}</span>

      <button
        className="pg-inline-btn"
        onClick={goNext}
        disabled={!canGoNext}
        aria-label="Next page"
        title="Next page"
      >
        <ChevronRight size={13} strokeWidth={2.4} />
      </button>
    </div>
  );
};

export default PaginationControl;
