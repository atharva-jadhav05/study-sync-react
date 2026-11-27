import { useState, useEffect, useRef } from 'react';
import {
  CheckSquare,
  Square,
  Plus,
  Trash2,
  ChevronDown,
  ChevronUp,
  ListTodo,
  Flame,
  X
} from 'lucide-react';
import './TodoList.css';

const PRIORITIES = [
  { id: 'low', label: 'Low', color: '#22c55e' },
  { id: 'medium', label: 'Medium', color: '#3b82f6' },
  { id: 'high', label: 'High', color: '#ef4444' }
];

function timeAgo(ts) {
  if (!ts) return '';
  const diffMs = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

const TodoList = ({ socket, roomId }) => {
  const [todos, setTodos] = useState([]);
  const [isOpen, setIsOpen] = useState(false);
  const [newTodoText, setNewTodoText] = useState('');
  const [newTodoPriority, setNewTodoPriority] = useState('medium');
  const [filter, setFilter] = useState('all'); // 'all' | 'active' | 'done'
  const dropdownRef = useRef(null);

  // Calculate progress
  const completedCount = todos.filter(t => t.completed).length;
  const totalCount = todos.length;
  const activeCount = totalCount - completedCount;
  const progressPercentage = totalCount > 0 ? (completedCount / totalCount) * 100 : 0;

  // Re-render periodically while open so "Xm ago" labels stay fresh
  // without needing a per-second ticker.
  const [, forceTick] = useState(0);
  useEffect(() => {
    if (!isOpen) return;
    const id = setInterval(() => forceTick(t => t + 1), 60000);
    return () => clearInterval(id);
  }, [isOpen]);

  // Get todos on mount
  useEffect(() => {
    if (socket && roomId) {
      socket.emit('get-todos', { roomId });
    }
  }, [socket, roomId]);

  // Listen for todo updates
  useEffect(() => {
    if (!socket) return;

    const handleTodosUpdated = ({ todos }) => {
      setTodos(todos);
    };

    socket.on('todos-updated', handleTodosUpdated);

    return () => {
      socket.off('todos-updated', handleTodosUpdated);
    };
  }, [socket]);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Add todo
  const handleAddTodo = (e) => {
    e.preventDefault();
    if (newTodoText.trim() && socket) {
      socket.emit('add-todo', {
        roomId,
        todo: { text: newTodoText.trim(), priority: newTodoPriority }
      });
      setNewTodoText('');
      setNewTodoPriority('medium');
    }
  };

  // Toggle todo
  const handleToggleTodo = (todoId) => {
    if (socket) {
      socket.emit('toggle-todo', { roomId, todoId });
    }
  };

  // Delete todo
  const handleDeleteTodo = (todoId) => {
    if (socket) {
      socket.emit('delete-todo', { roomId, todoId });
    }
  };

  // Clear all completed at once
  const handleClearCompleted = () => {
    if (!socket) return;
    todos.filter(t => t.completed).forEach(t => socket.emit('delete-todo', { roomId, todoId: t.id }));
  };

  const priorityMeta = (id) => PRIORITIES.find(p => p.id === id) || PRIORITIES[1];

  // Filter, then (for "all") sort incomplete-first so open tasks aren't
  // buried under ones you've already finished.
  const visibleTodos = todos
    .filter(t => filter === 'all' ? true : filter === 'active' ? !t.completed : t.completed)
    .slice()
    .sort((a, b) => filter === 'all' ? Number(a.completed) - Number(b.completed) : 0);

  const emptyMessage = {
    all: { title: 'No tasks yet', sub: 'Add your first study task above!' },
    active: { title: 'Nothing left to do', sub: 'Every task is checked off — nice work.' },
    done: { title: 'No completed tasks yet', sub: 'Finished tasks will show up here.' }
  }[filter];

  return (
    <div className="todo-dropdown-container" ref={dropdownRef}>
      {/* Button with Progress Indicator */}
      <button
        className="todo-toggle-btn"
        onClick={() => setIsOpen(!isOpen)}
      >
        <div className="todo-btn-content">
          <ListTodo size={18} />
          <div className="todo-stats">
            <span className="todo-count">
              {completedCount}/{totalCount}
            </span>
            <div className="todo-progress-mini">
              <div
                className="todo-progress-fill-mini"
                style={{ width: `${progressPercentage}%` }}
              />
            </div>
          </div>
          {isOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </div>
      </button>

      {/* Dropdown Panel */}
      {isOpen && (
        <div className="todo-dropdown-panel">
          <div className="todo-header">
            <h3>Study Tasks</h3>
            <div className="todo-progress-section">
              <div className="progress-row">
                <span className="progress-text">{completedCount} of {totalCount} completed</span>
                <span className="progress-percentage">{Math.round(progressPercentage)}%</span>
              </div>
              <div className="todo-progress-bar">
                <div
                  className="todo-progress-fill"
                  style={{ width: `${progressPercentage}%` }}
                />
              </div>
            </div>
          </div>

          {/* Add Todo Form */}
          <form className="todo-add-form" onSubmit={handleAddTodo}>
            <div className="todo-add-row">
              <input
                type="text"
                placeholder="Add a new task..."
                value={newTodoText}
                onChange={(e) => setNewTodoText(e.target.value)}
                maxLength={100}
                className="todo-input"
              />
              <button
                type="submit"
                className="todo-add-btn"
                disabled={!newTodoText.trim()}
                title="Add task"
              >
                <Plus size={17} />
              </button>
            </div>

            <div className="todo-priority-picker">
              <span className="todo-priority-picker-label">Priority</span>
              <div className="todo-priority-options">
                {PRIORITIES.map(p => (
                  <button
                    type="button"
                    key={p.id}
                    className={`todo-priority-chip priority-${p.id} ${newTodoPriority === p.id ? 'active' : ''}`}
                    onClick={() => setNewTodoPriority(p.id)}
                  >
                    <span className="todo-priority-dot" />
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          </form>

          {/* Filter chips */}
          <div className="todo-filters">
            <button className={`todo-filter-chip ${filter === 'all' ? 'active' : ''}`} onClick={() => setFilter('all')}>
              All <span className="todo-filter-count">{totalCount}</span>
            </button>
            <button className={`todo-filter-chip ${filter === 'active' ? 'active' : ''}`} onClick={() => setFilter('active')}>
              Active <span className="todo-filter-count">{activeCount}</span>
            </button>
            <button className={`todo-filter-chip ${filter === 'done' ? 'active' : ''}`} onClick={() => setFilter('done')}>
              Done <span className="todo-filter-count">{completedCount}</span>
            </button>
            {completedCount > 0 && (
              <button className="todo-clear-btn" onClick={handleClearCompleted} title="Delete all completed tasks">
                <X size={12} /> Clear done
              </button>
            )}
          </div>

          {/* Todo List */}
          <div className="todo-list">
            {visibleTodos.length === 0 ? (
              <div className="todo-empty">
                <ListTodo size={36} strokeWidth={1.5} />
                <p>{emptyMessage.title}</p>
                <span>{emptyMessage.sub}</span>
              </div>
            ) : (
              visibleTodos.map((todo) => {
                const meta = priorityMeta(todo.priority);
                const mine = socket && todo.createdBy === socket.id;
                return (
                  <div
                    key={todo.id}
                    className={`todo-item ${todo.completed ? 'completed' : ''}`}
                    style={{ '--priority-color': meta.color }}
                  >
                    <button
                      className="todo-checkbox"
                      onClick={() => handleToggleTodo(todo.id)}
                      title={todo.completed ? 'Mark as not done' : 'Mark as done'}
                    >
                      {todo.completed ? (
                        <CheckSquare size={19} className="check-icon" />
                      ) : (
                        <Square size={19} className="uncheck-icon" />
                      )}
                    </button>

                    <div className="todo-item-body">
                      <span className="todo-text">{todo.text}</span>
                      <div className="todo-item-meta">
                        {todo.priority === 'high' && !todo.completed && (
                          <span className="todo-priority-flag" title="High priority">
                            <Flame size={11} /> High
                          </span>
                        )}
                        {mine && <span className="todo-mine-badge">You</span>}
                        {todo.createdAt && <span className="todo-time-ago">{timeAgo(todo.createdAt)}</span>}
                      </div>
                    </div>

                    <button
                      className="todo-delete-btn"
                      onClick={() => handleDeleteTodo(todo.id)}
                      title="Delete task"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default TodoList;