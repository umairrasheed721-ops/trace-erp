document.addEventListener('DOMContentLoaded', async () => {
  const ERP_API_URL = 'https://trace-erp-production.up.railway.app/api/public/extension-tag-order';
  const orderInput = document.getElementById('order-id-input');
  const toast = document.getElementById('status-toast');
  const buttons = document.querySelectorAll('.tag-btn');
  const toggleOrderDetail = document.getElementById('toggle-order-detail');
  const toggleOrderList = document.getElementById('toggle-order-list');
  const sizePills = document.querySelectorAll('.size-pill');
  const updateBanner = document.getElementById('update-banner');

  function isNewerVersion(remote, local) {
    if (!remote || !local) return false;
    const r = String(remote).split('.').map(n => parseInt(n, 10) || 0);
    const l = String(local).split('.').map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(r.length, l.length); i++) {
      if ((r[i] || 0) > (l[i] || 0)) return true;
      if ((r[i] || 0) < (l[i] || 0)) return false;
    }
    return false;
  }

  async function checkExtensionUpdate() {
    if (!updateBanner) return;
    try {
      const localVer = chrome.runtime.getManifest().version || '1.0.0';
      const now = Date.now();
      const cached = await chrome.storage.local.get(['trace_latest_version', 'trace_update_check_ts']);
      let latestVer = cached.trace_latest_version;
      if (!latestVer || !cached.trace_update_check_ts || (now - cached.trace_update_check_ts) > 1800000) {
        const res = await fetch('https://trace-erp-production.up.railway.app/downloads/extension-meta.json', { cache: 'no-store' });
        const meta = await res.json();
        if (meta && meta.version) {
          latestVer = meta.version;
          await chrome.storage.local.set({ trace_latest_version: latestVer, trace_update_check_ts: now });
        }
      }
      if (isNewerVersion(latestVer, localVer)) {
        updateBanner.textContent = `🔄 Update v${latestVer} Available — Download ZIP`;
        updateBanner.style.display = 'block';
      }
    } catch (e) {}
  }
  checkExtensionUpdate();

  function updateSizePillsUI(activeSize) {
    sizePills.forEach(pill => {
      pill.classList.toggle('active', pill.getAttribute('data-size') === activeSize);
    });
  }

  try {
    const stored = await chrome.storage.local.get({
      trace_mod_order_detail: true,
      trace_mod_order_list: true,
      trace_widget_size: 'full'
    });
    if (toggleOrderDetail) toggleOrderDetail.checked = stored.trace_mod_order_detail !== false;
    if (toggleOrderList) toggleOrderList.checked = stored.trace_mod_order_list !== false;
    updateSizePillsUI(stored.trace_widget_size || 'full');
  } catch (e) {}

  if (toggleOrderDetail) {
    toggleOrderDetail.addEventListener('change', async () => {
      await chrome.storage.local.set({ trace_mod_order_detail: toggleOrderDetail.checked });
      showToast(toggleOrderDetail.checked ? '✅ Inside Order Assistant ON' : '⏸️ Inside Order Assistant OFF');
    });
  }

  if (toggleOrderList) {
    toggleOrderList.addEventListener('change', async () => {
      await chrome.storage.local.set({ trace_mod_order_list: toggleOrderList.checked });
      showToast(toggleOrderList.checked ? '✅ Orders List Row Actions ON' : '⚡ Orders List OFF (Fast Mode)');
    });
  }

  sizePills.forEach(pill => {
    pill.addEventListener('click', async () => {
      const nextSize = pill.getAttribute('data-size') || 'full';
      updateSizePillsUI(nextSize);
      await chrome.storage.local.set({ trace_widget_size: nextSize });
      showToast(`📐 Widget size: <strong>${nextSize.toUpperCase()}</strong>`);
    });
  });

  function showToast(msg, type = 'success') {
    toast.style.display = 'block';
    toast.className = type === 'success' ? 'toast-success' : 'toast-error';
    toast.innerHTML = msg;
    setTimeout(() => {
      toast.style.display = 'none';
    }, 3000);
  }

  // Try to auto-detect Order ID from active Chrome Tab
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.url) {
      const match = tab.url.match(/\/orders\/(\d+)/);
      if (match) {
        orderInput.value = match[1];
      }
    }
  } catch (e) {
    console.log('Tab query error:', e);
  }

  buttons.forEach(btn => {
    btn.addEventListener('click', async () => {
      const orderId = orderInput.value.trim();
      if (!orderId) {
        showToast('⚠️ Please enter an Order ID or open a Shopify Order page!', 'error');
        orderInput.focus();
        return;
      }

      const tag = btn.getAttribute('data-tag');
      btn.classList.add('btn-loading');

      try {
        const res = await fetch(ERP_API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopify_order_id: orderId, tag, action: 'add' })
        });

        const data = await res.json();
        if (data.success) {
          showToast(`✅ Tag <strong>"${tag}"</strong> applied! Reloading...`, 'success');
          try {
            const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (activeTab && activeTab.id) {
              setTimeout(() => {
                chrome.tabs.reload(activeTab.id);
              }, 600);
            }
          } catch(tabErr){}
        } else {
          showToast(`❌ Error: ${data.error || 'Failed to apply tag'}`, 'error');
        }
      } catch (err) {
        console.error('Extension error:', err);
        showToast('❌ Server error: Unable to reach TRACE ERP', 'error');
      } finally {
        btn.classList.remove('btn-loading');
      }
    });
  });
});
