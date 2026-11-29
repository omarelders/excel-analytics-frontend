import React, { useState, useRef, useEffect } from 'react';
import { GripVertical } from 'lucide-react';
import './ExportModal.css';

const POSITIVE_INT_RE = /^[1-9]\d*$/;

const parseExportLimit = (rawValue) => {
  const trimmed = String(rawValue ?? '').trim();
  if (trimmed === '') return { valid: true, value: null, error: '' };
  if (!POSITIVE_INT_RE.test(trimmed)) {
    return { valid: false, value: null, error: 'الرجاء إدخال عدد صحيح أكبر من 0' };
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return { valid: false, value: null, error: 'الرجاء إدخال عدد صحيح أكبر من 0' };
  }
  return { valid: true, value: parsed, error: '' };
};

export default function ExportModal({ isOpen, onClose, onExport, columns }) {
  const [selectedColumns, setSelectedColumns] = useState(() => new Set((columns || []).map(col => col.key)));
  const [selectAll, setSelectAll] = useState(true);
  const [exportLimit, setExportLimit] = useState('');
  const [limitError, setLimitError] = useState('');

  // Custom ordering state
  const [localColumns, setLocalColumns] = useState(() => [...(columns || [])]);
  const [draggedIdx, setDraggedIdx] = useState(null);
  const draggedIdxRef = useRef(null);
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);

  // Initialize all columns as selected when modal opens
  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen && columns?.length) {
      setSelectedColumns(new Set(columns.map(col => col.key)));
      setSelectAll(true);
      setExportLimit('');
      setLimitError('');
      setLocalColumns([...columns]);
      setDraggedIdx(null);
    }
  }

  useEffect(() => {
    draggedIdxRef.current = null;
  }, [isOpen]);

  // Handle Drag & Drop
  const onDragStart = (e, index) => {
    draggedIdxRef.current = index;
    setDraggedIdx(index);
    // Required for Firefox
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      // Workaround for some browsers requiring data to be set
      e.dataTransfer.setData('text/plain', String(index));
    }
  };

  const onDragOver = (e, index) => {
    e.preventDefault(); // Necessary to allow dropping
    const fromIndex = draggedIdxRef.current;
    if (fromIndex === null || fromIndex === index) return;

    draggedIdxRef.current = index;
    setLocalColumns((prev) => {
      if (fromIndex < 0 || fromIndex >= prev.length || index < 0 || index >= prev.length) {
        return prev;
      }
      const next = [...prev];
      const [draggedItem] = next.splice(fromIndex, 1);
      next.splice(index, 0, draggedItem);
      return next;
    });
    setDraggedIdx(index);
  };

  const onDragEnd = () => {
    draggedIdxRef.current = null;
    setDraggedIdx(null);
  };

  const handleToggleColumn = (key) => {
    const newKeys = new Set(selectedColumns);
    if (newKeys.has(key)) {
      newKeys.delete(key);
      setSelectAll(false);
    } else {
      newKeys.add(key);
      if (newKeys.size === Math.max(1, columns.length)) {
        setSelectAll(true);
      }
    }
    setSelectedColumns(newKeys);
  };

  const handleToggleAll = () => {
    if (selectAll) {
      setSelectedColumns(new Set());
      setSelectAll(false);
    } else {
      setSelectedColumns(new Set(columns.map(col => col.key)));
      setSelectAll(true);
    }
  };

  const handleLimitChange = (e) => {
    const nextVal = e.target.value;
    setExportLimit(nextVal);
    const validation = parseExportLimit(nextVal);
    setLimitError(validation.error);
  };

  const handleExport = () => {
    const validation = parseExportLimit(exportLimit);
    if (!validation.valid) {
      setLimitError(validation.error);
      return;
    }
    const orderedSelected = localColumns.filter(col => selectedColumns.has(col.key)).map(col => col.key);
    onExport(orderedSelected, validation.value);
  };

  if (!isOpen) return null;

  return (
    <div className="export-modal-overlay" onClick={onClose}>
      <div className="export-modal" onClick={e => e.stopPropagation()}>
        <div className="export-modal-header">
          <h3>تحميل ملف اكسيل</h3>
        </div>

        <div className="export-modal-content">
          <div className="export-search-container">
            <div className="export-limit-container">
              <label>عدد السجلات (اختياري)</label>
              <input 
                type="number" 
                placeholder="الكل" 
                min="1"
                step="1"
                value={exportLimit}
                onChange={handleLimitChange}
                aria-invalid={Boolean(limitError)}
              />
              {limitError && (
                <span className="export-limit-error" style={{ color: 'hsl(var(--destructive))', fontSize: '0.75rem', marginTop: '0.25rem', display: 'block' }}>
                  {limitError}
                </span>
              )}
            </div>
            
            <div className="export-checkbox-container">
              <label htmlFor="selectAllExport" className="select-all-label">تحديد الكل</label>
              <input 
                id="selectAllExport"
                type="checkbox" 
                className="export-checkbox"
                checked={selectAll}
                onChange={handleToggleAll}
                title="تحديد الكل / إلغاء تحديد الكل"
              />
            </div>
          </div>

          <div className="export-columns-list">
            {localColumns.map((col, idx) => (
              <div 
                key={col.key} 
                className={`export-column-item ${draggedIdx === idx ? 'dragging' : ''}`}
                draggable={true}
                onDragStart={(e) => onDragStart(e, idx)}
                onDragOver={(e) => onDragOver(e, idx)}
                onDragEnd={onDragEnd}
              >
                <GripVertical 
                  size={16} 
                  className="drag-handle" 
                  title="اسحب لإعادة الترتيب"
                />
                <span className="column-label">{col.label}</span>
                <input 
                  type="checkbox" 
                  className="export-checkbox"
                  checked={selectedColumns.has(col.key)}
                  onChange={() => handleToggleColumn(col.key)}
                />
              </div>
            ))}
          </div>
        </div>

        <div className="export-modal-footer">
          <button
            className="export-save-btn"
            onClick={handleExport}
            disabled={selectedColumns.size === 0 || Boolean(limitError)}
          >
            حفظ
          </button>
          <button className="export-cancel-btn" onClick={onClose}>
            إلغاء
          </button>
        </div>
      </div>
    </div>
  );
}
