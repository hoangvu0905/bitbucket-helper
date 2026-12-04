// Content script for Jira pages (registered for the configured Jira domain)
// Adds a "Bitbucket" button and a "More actions" menu item that show the pull requests of the issue

const STATUS_ACTIONS_SELECTOR = '[data-testid="status-category-actions-container.status-category-actions-container"] [data-actions-wrapped]';

const BUTTON_PLACEMENTS = [
  {
    selector: `${STATUS_ACTIONS_SELECTOR} + div > div`,
    className: 'bitbucket-pr-button-toolbar',
    prepend: true
  },
  {
    selector: STATUS_ACTIONS_SELECTOR,
    className: 'bitbucket-pr-button-toolbar',
    prepend: false
  },
  {
    selector: 'div[data-testid="issue.views.issue-base.context.status-and-approvals-wrapper.status-and-approval"]>div',
    className: 'bitbucket-pr-button-status',
    prepend: false
  }
];

const CURRENT_ISSUE_KEY_SELECTOR = '[data-testid="issue.views.issue-base.foundation.breadcrumbs.current-issue.item"]';
const MORE_ACTIONS_MENU_SELECTOR = '[data-testid="meatball-menu.content"]';
const ISSUE_MORE_ACTIONS_CONTENT_SELECTOR = '[data-testid^="issue-meatball-menu"]';
const MENU_ITEM_TITLE_SELECTOR = '[data-item-title]';
const JIRA_KEY_PATTERN = /^[A-Z][A-Z\d_]*-\d+$/;

const BUTTON_ID = 'bitbucket-pr-button';
const BUTTON_LABEL = 'Bitbucket';
const MENU_SECTION_ID = 'bitbucket-pr-menu-section';
const MENU_ITEM_LABEL = 'Bitbucket pull requests';
const PAGE_CHECK_DELAY = 200;

// Prefix of the sessionStorage keys caching the table data per Jira key
const STORED_TABLE_KEY = 'bitbucket-pr-table';

// Jira keys auto-load has already fetched, so a re-added button does not fetch again
const autoLoadedKeys = new Set();
const loadingKeys = new Set();

let pageCheckScheduled = false;

function schedulePageCheck() {
  if (pageCheckScheduled) {
    return;
  }
  pageCheckScheduled = true;
  setTimeout(() => {
    pageCheckScheduled = false;
    syncButton();
    syncMoreActionsMenu();
  }, PAGE_CHECK_DELAY);
}

function getJiraKey() {
  return getJiraKeyFromPage() || getJiraKeyFromUrl();
}

function getJiraKeyFromPage() {
  const element = document.querySelector(CURRENT_ISSUE_KEY_SELECTOR);
  const text = element ? element.textContent.trim() : '';
  return JIRA_KEY_PATTERN.test(text) ? text : null;
}

function getJiraKeyFromUrl() {
  const selectedIssue = new URLSearchParams(window.location.search).get('selectedIssue');
  if (selectedIssue && JIRA_KEY_PATTERN.test(selectedIssue)) {
    return selectedIssue;
  }

  const match = window.location.pathname.match(/\/browse\/([A-Z][A-Z\d_]*-\d+)/);
  return match ? match[1] : null;
}

function findButtonPlacement() {
  for (const placement of BUTTON_PLACEMENTS) {
    const container = document.querySelector(placement.selector);
    if (container) {
      return { ...placement, container };
    }
  }
  return null;
}

function syncButton() {
  const placement = findButtonPlacement();
  const jiraKey = getJiraKey();
  const button = document.getElementById(BUTTON_ID);

  if (button) {
    if (placement && button.parentElement === placement.container && button.dataset.jiraKey === jiraKey) {
      return;
    }
    button.remove();
  }

  if (placement && jiraKey) {
    addBitbucketButton(placement, jiraKey);
  }
}

/**
 * Add Bitbucket button to Jira page
 */
function addBitbucketButton(placement, jiraKey) {
  const button = document.createElement('button');
  button.id = BUTTON_ID;
  button.type = 'button';
  button.className = `bitbucket-pr-button ${placement.className}`;
  button.title = 'View Bitbucket Pull Requests';
  button.dataset.jiraKey = jiraKey;
  button.addEventListener('click', () => showPullRequests(jiraKey));

  renderButton(button);
  if (placement.prepend) {
    placement.container.prepend(button);
  } else {
    placement.container.appendChild(button);
  }

  checkAndAutoLoad(jiraKey);
}

/**
 * Check if auto-load is enabled and fetch data
 * Runs whenever the button is added, since Jira may render the button container late or re-render it
 */
async function checkAndAutoLoad(jiraKey) {
  const settings = await chrome.storage.local.get(['autoLoadData']);
  if (settings.autoLoadData !== true) {
    return;
  }

  if (getStoredTable(jiraKey) || autoLoadedKeys.has(jiraKey)) {
    return;
  }

  autoLoadedKeys.add(jiraKey);
  loadPullRequests(jiraKey, true);
}

function syncMoreActionsMenu() {
  const menu = document.querySelector(MORE_ACTIONS_MENU_SELECTOR);
  if (!menu || !menu.querySelector(ISSUE_MORE_ACTIONS_CONTENT_SELECTOR)) {
    return;
  }

  const jiraKey = getJiraKey();
  const section = document.getElementById(MENU_SECTION_ID);
  if (section) {
    if (menu.contains(section) && section.dataset.jiraKey === jiraKey) {
      return;
    }
    section.remove();
  }

  if (jiraKey) {
    addMenuSection(menu, jiraKey);
  }
}

function addMenuSection(menu, jiraKey) {
  const { section, item, title } = createMenuSection(menu);
  section.id = MENU_SECTION_ID;
  section.dataset.jiraKey = jiraKey;
  title.textContent = menuItemLabel(jiraKey);

  item.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeMoreActionsMenu(menu);
    showPullRequests(jiraKey);
  });

  menu.insertBefore(section, menu.firstChild);
}

function createMenuSection(menu) {
  const template = [...menu.querySelectorAll('[role="menuitem"]')]
    .find(item => !item.hasAttribute('aria-haspopup') && item.querySelector(MENU_ITEM_TITLE_SELECTOR));
  if (!template) {
    return createPlainMenuSection();
  }

  const templateSection = topLevelChild(menu, template);
  const section = templateSection.cloneNode(true);
  const item = elementAtPath(section, childIndexPath(templateSection, template));
  removeAllButPath(section, item);

  const title = item.querySelector(MENU_ITEM_TITLE_SELECTOR);
  removeAllButPath(item, title);

  section.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'));
  item.removeAttribute('aria-disabled');
  return { section, item, title };
}

function childIndexPath(ancestor, element) {
  const path = [];
  for (let node = element; node !== ancestor; node = node.parentElement) {
    path.unshift([...node.parentElement.children].indexOf(node));
  }
  return path;
}

function elementAtPath(root, path) {
  return path.reduce((node, index) => node.children[index], root);
}

function removeAllButPath(root, element) {
  for (let node = element; node !== root; node = node.parentElement) {
    [...node.parentElement.children]
      .filter(sibling => sibling !== node)
      .forEach(sibling => sibling.remove());
  }
}

function createPlainMenuSection() {
  const section = document.createElement('div');
  section.className = 'bitbucket-pr-menu-section';

  const item = document.createElement('button');
  item.type = 'button';
  item.setAttribute('role', 'menuitem');
  item.className = 'bitbucket-pr-menu-item';
  section.appendChild(item);

  return { section, item, title: item };
}

function topLevelChild(ancestor, element) {
  let child = element;
  while (child.parentElement !== ancestor) {
    child = child.parentElement;
  }
  return child;
}

function closeMoreActionsMenu(menu) {
  menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
}

function menuItemLabel(jiraKey) {
  if (loadingKeys.has(jiraKey)) {
    return `${MENU_ITEM_LABEL} (loading...)`;
  }
  const count = storedPullRequestCount(jiraKey);
  return count > 0 ? `${MENU_ITEM_LABEL} (${count})` : MENU_ITEM_LABEL;
}

function showPullRequests(jiraKey) {
  const storedTable = getStoredTable(jiraKey);
  if (storedTable) {
    if (storedTable.pullRequests.length > 0) {
      showPRPopup(storedTable.pullRequests);
    } else {
      showMessage('No pull requests found');
    }
    return;
  }

  if (loadingKeys.has(jiraKey)) {
    showMessage('Pull requests are loading...');
    return;
  }

  loadPullRequests(jiraKey, false);
}

/**
 * Request pull requests from the background script and update the button
 * Auto-load only updates the button: it shows no popup, and stays silent on errors and empty results
 */
async function loadPullRequests(jiraKey, isAutoLoad) {
  loadingKeys.add(jiraKey);
  refreshIssueControls(jiraKey);

  let response;
  try {
    response = await chrome.runtime.sendMessage({ action: 'getPullRequests', jiraKey });
  } catch (error) {
    console.error('Runtime error:', error);
    response = { success: false, message: 'Extension error: ' + error.message };
  } finally {
    loadingKeys.delete(jiraKey);
  }

  if (response.success && response.pullRequests.length > 0) {
    storeTable(jiraKey, response.pullRequests);
  }
  refreshIssueControls(jiraKey);

  if (isAutoLoad || getJiraKey() !== jiraKey) {
    return;
  }

  if (!response.success) {
    showError(response.message);
  } else if (response.pullRequests.length > 0) {
    showPRPopup(response.pullRequests);
  } else {
    showMessage(response.message || 'No pull requests found');
  }
}

function refreshIssueControls(jiraKey) {
  const button = document.getElementById(BUTTON_ID);
  if (button && button.dataset.jiraKey === jiraKey) {
    renderButton(button);
  }

  const section = document.getElementById(MENU_SECTION_ID);
  if (section && section.dataset.jiraKey === jiraKey) {
    const title = section.querySelector(MENU_ITEM_TITLE_SELECTOR) || section.querySelector('[role="menuitem"]');
    title.textContent = menuItemLabel(jiraKey);
  }
}

function renderButton(button) {
  const jiraKey = button.dataset.jiraKey;
  const isLoading = loadingKeys.has(jiraKey);
  const count = storedPullRequestCount(jiraKey);

  button.disabled = isLoading;
  button.classList.toggle('loading', isLoading);
  button.classList.toggle('has-prs', count > 0);

  if (isLoading) {
    button.textContent = 'Loading...';
  } else {
    button.textContent = count > 0 ? `${BUTTON_LABEL} (${count})` : BUTTON_LABEL;
  }
}

function storedPullRequestCount(jiraKey) {
  const storedTable = getStoredTable(jiraKey);
  return storedTable ? storedTable.pullRequests.length : 0;
}

/**
 * Create a link opening in a new tab
 */
function createLink(url, className, text) {
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.className = className;
  link.textContent = text;
  return link;
}

/**
 * Show PR popup
 */
function showPRPopup(pullRequests) {
  // Remove existing popup if any
  const existingPopup = document.getElementById('bitbucket-pr-popup');
  if (existingPopup) {
    existingPopup.remove();
  }

  // Create popup overlay
  const popup = document.createElement('div');
  popup.id = 'bitbucket-pr-popup';
  popup.className = 'bitbucket-pr-popup';

  // Create popup container
  const container = document.createElement('div');

  // Create header
  const header = document.createElement('div');
  header.className = 'popup-header';
  header.innerHTML = `
    <h3>Pull Requests (${pullRequests.length})</h3>
    <button class="close-button">×</button>
  `;

  // Create content
  const content = document.createElement('div');
  content.className = 'popup-content';

  // Create table
  const table = document.createElement('table');
  table.className = 'pr-table';

  // Create table header
  const thead = document.createElement('thead');
  thead.innerHTML = `
    <tr>
      <th>PR ID</th>
      <th>Title</th>
      <th>Author</th>
      <th>Target Branch</th>
      <th>State</th>
    </tr>
  `;
  table.appendChild(thead);

  // Create table body
  const tbody = document.createElement('tbody');
  pullRequests.forEach(pr => {
    const row = document.createElement('tr');

    // PR ID (clickable link)
    const idCell = document.createElement('td');
    idCell.appendChild(createLink(pr.url, 'pr-id-link', `#${pr.id}`));
    row.appendChild(idCell);

    // Title (clickable link)
    const titleCell = document.createElement('td');
    titleCell.className = 'pr-title';
    const titleLink = createLink(pr.url, 'pr-title-link', pr.title);
    titleLink.title = pr.title; // Show full title on hover
    titleCell.appendChild(titleLink);
    row.appendChild(titleCell);

    // Author
    const authorCell = document.createElement('td');
    authorCell.textContent = pr.author;
    row.appendChild(authorCell);

    // Target Branch
    const branchCell = document.createElement('td');
    branchCell.className = 'pr-branch';
    branchCell.textContent = pr.targetBranch;
    row.appendChild(branchCell);

    // State
    const stateCell = document.createElement('td');
    const stateBadge = document.createElement('span');
    stateBadge.className = `pr-state pr-state-${pr.state.toLowerCase()}`;
    stateBadge.textContent = pr.state;
    stateCell.appendChild(stateBadge);
    row.appendChild(stateCell);

    tbody.appendChild(row);
  });
  table.appendChild(tbody);

  content.appendChild(table);
  container.appendChild(header);
  container.appendChild(content);
  popup.appendChild(container);

  // Add close handler
  const closeButton = popup.querySelector('.close-button');
  closeButton.addEventListener('click', () => popup.remove());

  // Close on outside click
  popup.addEventListener('click', (e) => {
    if (e.target === popup) {
      popup.remove();
    }
  });

  // Add to page
  document.body.appendChild(popup);
}

/**
 * Show error message
 */
function showError(message) {
  showNotification(message, 'error');
}

/**
 * Show info message
 */
function showMessage(message) {
  showNotification(message, 'info');
}

/**
 * Show notification
 */
function showNotification(message, type = 'info') {
  // Remove existing notification
  const existing = document.getElementById('bitbucket-notification');
  if (existing) {
    existing.remove();
  }

  // Create notification
  const notification = document.createElement('div');
  notification.id = 'bitbucket-notification';
  notification.className = `bitbucket-notification ${type}`;
  notification.textContent = message;

  document.body.appendChild(notification);

  // Auto-remove after 5 seconds
  setTimeout(() => {
    notification.remove();
  }, 5000);
}

/**
 * Store table data for a Jira key in the page
 * Note: Data persists indefinitely in sessionStorage until browser/tab is closed or refreshed
 * Users must refresh the page to fetch new data
 */
function storeTable(jiraKey, pullRequests) {
  try {
    const tableData = {
      pullRequests: pullRequests
    };
    // Store in sessionStorage for the current page session
    sessionStorage.setItem(STORED_TABLE_KEY + '-' + jiraKey, JSON.stringify(tableData));
  } catch (error) {
    console.error('Error storing table data:', error);
  }
}

/**
 * Get stored table data for a Jira key
 * Note: Returns cached data without expiration check - refresh browser to get new data
 * Handles backward compatibility with old cache format that included timestamp
 */
function getStoredTable(jiraKey) {
  try {
    const stored = sessionStorage.getItem(STORED_TABLE_KEY + '-' + jiraKey);
    if (!stored) return null;

    const tableData = JSON.parse(stored);
    // Backward compatibility: old cache format had timestamp field, just return pullRequests
    return tableData;
  } catch (error) {
    console.error('Error getting stored table data:', error);
    return null;
  }
}

schedulePageCheck();

const observer = new MutationObserver(schedulePageCheck);
observer.observe(document, { subtree: true, childList: true });
