(() => {

  "use strict";

  if (window.__wordFromFernandoAnnotationsLoaded) return;
  window.__wordFromFernandoAnnotationsLoaded = true;



  // ============================================================

  // 1. Supabase 配置

  // ============================================================



  const SUPABASE_URL = "https://tmktgmoqdvsdenffsolt.supabase.co";



  // 请替换成你原来 annotation.js 中的 publishable/anon key

  const SUPABASE_ANON_KEY = "sb_publishable_PAS4a4IYDT3AoJN24l7zVw_WmoYAG6I";



  if (!window.supabase) {

    console.error(

      "[Annotations] Supabase SDK 未加载。请检查 supabase-js 的 script。"

    );

    return;

  }



  const supabaseClient = window.supabase.createClient(

    SUPABASE_URL,

    SUPABASE_ANON_KEY,
    { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }

  );



  // ============================================================

  window.annotationSupabaseClient = supabaseClient;

  // 2. DOM 元素

  // ============================================================



  const sidebar = document.getElementById("annotation-sidebar");

  const list = document.getElementById("annotation-list");
  const loadStatus = document.getElementById("annotation-load-status");

  const dialog = document.getElementById("annotation-dialog");

  const form = document.getElementById("annotation-form");



  if (!sidebar || !list) {

    console.error(

      "[Annotations] 找不到 #annotation-sidebar 或 #annotation-list。"

    );

    return;

  }



  function setAnnotationLoadStatus(message = "") {
    if (!loadStatus) return;
    loadStatus.replaceChildren();
    loadStatus.hidden = !message;
    if (!message) return;
    const text = document.createElement("span");
    text.textContent = message;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "重试加载评论";
    retry.addEventListener("click", () => refresh());
    loadStatus.append(text, document.createTextNode(" "), retry);
  }

  // 保存评论栏原本的位置，桌面端恢复时会用到

  const originalSidebarParent = sidebar.parentNode;

  const originalSidebarNextSibling = sidebar.nextSibling;



  // ============================================================

  // 3. 状态变量

  // ============================================================



  let currentUserId = null;
  let currentUserEmail = "";
  const SITE_OWNER_EMAIL = "jerryandhank1215@gmail.com";

  let currentAnnotations = [];

  let currentReplies = [];

  let readReplyIds = new Set();
  const notificationBaselines = new Set();

  let selectedRange = null;

  let selectedText = "";

  let currentPagePath = "";



  let refreshTimer = null;
  let commentScrollSyncTimer = null;
  let articleScrollSyncTimer = null;
  let lastScrollSyncedAnnotationId = null;
  let lastArticleSyncedAnnotationId = null;
  let syncLockSource = null;
  let syncLockUntil = 0;
  let userScrollSource = null;
  let userScrollAt = 0;

  let realtimeChannel = null;
  let realtimePagePath = "";

  let repositionTimer = null;

  let sidebarResizeObserver = null;

  let topReplyNotice = null;

  let bottomReplyNotice = null;



  const MOBILE_QUERY = "(max-width: 900px)";

  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

  const IMAGE_BUCKET = "annotation-images";

  const SIDEBAR_WIDTH_KEY = "annotation-sidebar-width";

  const MIN_SIDEBAR_WIDTH = 320;

  const MAX_SIDEBAR_WIDTH = 1000;



  // ============================================================

  // 4. 基础工具

  // ============================================================



  function isMobile() {

    return window.matchMedia(MOBILE_QUERY).matches;

  }



  function getArticleRoot() {

    return document.querySelector(".markdown-section");

  }



  function getCurrentPagePath() {

    // Docsify 通常使用 hash 路由

    const hash = window.location.hash || "#/";



    // 去除查询参数，保留当前文章路径

    // Preserve the established annotation page_path while published articles
    // use a distinct Docsify path per slug.
    const routeAndQuery = hash.replace(/^#/, "");
    const [routePath, query = ""] = routeAndQuery.split("?");
    let route = routePath;
    if (routePath === "/published") {
      const slug = new URLSearchParams(query).get("slug");
      if (slug) route = `/published?slug=${encodeURIComponent(slug)}`;
    } else {
      const publishedMatch = routePath.match(/^\/published\/([^/]+)$/);
      if (publishedMatch) {
        try { route = `/published?slug=${encodeURIComponent(decodeURIComponent(publishedMatch[1]))}`; }
        catch { route = routePath; }
      }
    }



    return route || "/";

  }



  function escapeHtml(value) {

    return String(value ?? "")

      .replace(/&/g, "&amp;")

      .replace(/</g, "&lt;")

      .replace(/>/g, "&gt;")

      .replace(/"/g, "&quot;")

      .replace(/'/g, "&#039;");

  }



  function formatDate(value) {

    if (!value) return "";



    const date = new Date(value);



    if (Number.isNaN(date.getTime())) {

      return "";

    }



    return date.toLocaleString(undefined, {

      year: "numeric",

      month: "short",

      day: "numeric",

      hour: "2-digit",

      minute: "2-digit"

    });

  }



  // ============================================================

  // 5. 匿名用户登录

  // ============================================================



  let guestSessionPromise = null;

  function ensureGuestSession() {
    if (guestSessionPromise) return guestSessionPromise;
    guestSessionPromise = (async () => {
      try {
        const { data: { session }, error: sessionError } = await supabaseClient.auth.getSession();
        if (sessionError) throw sessionError;
        if (session?.user) {
          currentUserId = session.user.id;
          currentUserEmail = session.user.email?.toLowerCase() || "";
          return currentUserId;
        }
        const { data, error } = await supabaseClient.auth.signInAnonymously();
        if (error) throw error;
        currentUserId = data.user?.id ?? data.session?.user?.id ?? null;
        currentUserEmail = data.user?.email?.toLowerCase() || data.session?.user?.email?.toLowerCase() || "";
        if (!currentUserId) throw new Error("匿名登录成功，但没有取得 user ID。");
        return currentUserId;
      } catch (error) {
        console.error("[Annotations] 匿名登录失败：", error);
        throw error;
      }
    })().finally(() => { guestSessionPromise = null; });
    return guestSessionPromise;
  }

  // 6. Range 与文本偏移量转换

  // ============================================================



  function pointToOffset(root, targetNode, targetOffset) {

    const walker = document.createTreeWalker(

      root,

      NodeFilter.SHOW_TEXT,

      {

        acceptNode(node) {

          if (!node.nodeValue || !node.nodeValue.length) {

            return NodeFilter.FILTER_REJECT;

          }



          // 忽略评论栏、脚本等非文章区域

          if (node.parentElement?.closest("#annotation-sidebar")) {

            return NodeFilter.FILTER_REJECT;

          }



          return NodeFilter.FILTER_ACCEPT;

        }

      }

    );



    let total = 0;

    let node;



    while ((node = walker.nextNode())) {

      if (node === targetNode) {

        return total + targetOffset;

      }



      total += node.nodeValue.length;

    }



    return null;

  }



  function offsetToRange(root, startOffset, endOffset) {

    if (

      !root ||

      !Number.isInteger(startOffset) ||

      !Number.isInteger(endOffset) ||

      startOffset < 0 ||

      endOffset <= startOffset

    ) {

      return null;

    }



    const walker = document.createTreeWalker(

      root,

      NodeFilter.SHOW_TEXT,

      {

        acceptNode(node) {

          if (!node.nodeValue || !node.nodeValue.length) {

            return NodeFilter.FILTER_REJECT;

          }



          if (node.parentElement?.closest("#annotation-sidebar")) {

            return NodeFilter.FILTER_REJECT;

          }



          return NodeFilter.FILTER_ACCEPT;

        }

      }

    );



    let position = 0;

    let startNode = null;

    let startNodeOffset = 0;

    let endNode = null;

    let endNodeOffset = 0;

    let node;



    while ((node = walker.nextNode())) {

      const length = node.nodeValue.length;

      const nextPosition = position + length;



      if (startNode === null && startOffset >= position &&

          startOffset <= nextPosition) {

        startNode = node;

        startNodeOffset = startOffset - position;

      }



      if (endOffset >= position && endOffset <= nextPosition) {

        endNode = node;

        endNodeOffset = endOffset - position;

        break;

      }



      position = nextPosition;

    }



    if (!startNode || !endNode) {

      return null;

    }



    try {

      const range = document.createRange();



      range.setStart(startNode, startNodeOffset);

      range.setEnd(endNode, endNodeOffset);



      return range;

    } catch (error) {

      console.warn("[Annotations] 无法恢复选中文字：", error);

      return null;

    }

  }



  // ============================================================

  // 7. 清除文章中的评论高亮

  // ============================================================



  function clearHighlights() {

    const root = getArticleRoot();



    if (!root) return;



    const marks = root.querySelectorAll("mark.annotation-highlight");



    marks.forEach((mark) => {

      const parent = mark.parentNode;



      if (!parent) return;



      parent.replaceChild(

        document.createTextNode(mark.textContent || ""),

        mark

      );



      parent.normalize();

    });

  }



  // ============================================================

  // 8. 恢复评论高亮

  // ============================================================



  function applyHighlights() {

    const root = getArticleRoot();



    if (!root) return;



    clearHighlights();



    const annotations = [...currentAnnotations]

      .filter((item) =>

        Number.isInteger(item.start_offset) &&

        Number.isInteger(item.end_offset) &&

        item.end_offset > item.start_offset

      )

      .sort((a, b) => b.start_offset - a.start_offset);



    annotations.forEach((annotation) => {

      const range = offsetToRange(

        root,

        annotation.start_offset,

        annotation.end_offset

      );



      if (!range || range.collapsed) return;



      try {

        const mark = document.createElement("mark");



        mark.className = "annotation-highlight";

        mark.dataset.annotationId = annotation.id;

        mark.title = "查看相关评论";



        range.surroundContents(mark);

      } catch {

        // 当选区跨越多个 HTML 元素时，surroundContents 可能失败。

        // 这里跳过该高亮，避免破坏文章 DOM。

      }

    });

  }



  // ============================================================

  // 9. 从 Supabase 加载评论

  // ============================================================



  function setupHighlightCommentNavigation() {
    const root = getArticleRoot();
    if (!root || root.dataset.annotationCommentNavigationBound === "true") return;
    root.dataset.annotationCommentNavigationBound = "true";

    root.addEventListener("click", (event) => {
      if (!isMobile()) return;
      const mark = event.target.closest?.("mark.annotation-highlight[data-annotation-id]");
      if (!mark || !root.contains(mark)) return;
      const annotation = currentAnnotations.find((item) => item.id === mark.dataset.annotationId);
      if (!annotation) return;

      event.preventDefault();
      event.stopPropagation();
      const unreadReplies = currentReplies
        .filter((reply) => reply.parent_id === annotation.id && reply.user_id !== currentUserId && !readReplyIds.has(reply.id))
        .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
      const unreadComment = annotation.user_id !== currentUserId && !readReplyIds.has(annotation.id);
      scrollToCommentCard(annotation, unreadReplies[0]?.id || null);
      const toMarkRead = [...(unreadComment ? [annotation] : []), ...unreadReplies];
      if (toMarkRead.length) markRepliesRead(toMarkRead);
    });
  }

  async function loadAnnotations(pagePath) {

    const {

      data,

      error

    } = await supabaseClient

      .from("annotations")

      .select(

        "id, page_path, selected_text, prefix, suffix, start_offset, end_offset, nickname, body, user_id, created_at, parent_id, image_path"

      )

      .eq("page_path", pagePath)

      .order("created_at", { ascending: true });



    if (error) {

      console.error("[Annotations] 加载评论失败：", error);

      throw error;

    }



    currentAnnotations = data || [];



    // Replies are separate rows in the same table; legacy top-level rows have parent_id = null.

    currentReplies = currentAnnotations.filter((item) => item.parent_id);

    currentAnnotations = currentAnnotations
      .filter((item) => !item.parent_id)
      .sort((a, b) => {
        const getOffset = (item) => {
          if (item.start_offset === null || item.start_offset === undefined || item.start_offset === "") return Number.MAX_SAFE_INTEGER;
          const offset = Number(item.start_offset);
          return Number.isInteger(offset) ? offset : Number.MAX_SAFE_INTEGER;
        };
        const aOffset = getOffset(a);
        const bOffset = getOffset(b);
        if (aOffset !== bOffset) return aOffset - bOffset;
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      });



    const allNotifications = [...currentAnnotations, ...currentReplies];
    const allNotificationIds = allNotifications.map((item) => item.id);
    let readError = null;
    readReplyIds = new Set();

    if (currentUserId && allNotificationIds.length) {
      const { data: reads, error } = await supabaseClient
        .from("annotation_reply_reads")
        .select("reply_id")
        .eq("user_id", currentUserId)
        .in("reply_id", allNotificationIds);
      readError = error;
      if (readError) {
        console.warn("[Annotations] Read receipts unavailable; comments will still be shown.", readError);
      } else {
        readReplyIds = new Set((reads || []).map((row) => row.reply_id));
      }
    }

    if (currentUserId && !readError) {
      const baselineKey = `annotation-notification-baseline:${currentUserId}:${encodeURIComponent(pagePath)}`;
      let baselineStored = notificationBaselines.has(baselineKey);
      try {
        baselineStored = baselineStored || localStorage.getItem(baselineKey) === "1";
      } catch { /* Keep a per-session baseline if browser storage is disabled. */ }

      // Existing read receipts indicate that this user has already established
      // a baseline on another visit/device. Otherwise mark current rows as history.
      const baselineExistsInDatabase = allNotifications.some((item) => readReplyIds.has(item.id));
      if (baselineExistsInDatabase) baselineStored = true;
      if (!baselineStored) {
        await markRepliesRead(allNotifications);
        const baselineSaved = allNotifications.every((item) => readReplyIds.has(item.id));
        if (baselineSaved) {
          notificationBaselines.add(baselineKey);
          try { localStorage.setItem(baselineKey, "1"); } catch { /* The in-memory baseline still protects this page session. */ }
        }
      } else {
        notificationBaselines.add(baselineKey);
        try { localStorage.setItem(baselineKey, "1"); } catch { /* Database read receipts remain authoritative. */ }
      }
    }



    return currentAnnotations;

  }



  function scrollToCommentCard(annotation, replyId = null) {
    if (!annotation) return false;
    const card = list.querySelector(`.annotation-card[data-annotation-id="${CSS.escape(annotation.id)}"]`);
    if (!card) return false;

    if (sidebar.classList.contains("annotations-collapsed")) {
      sidebar.classList.remove("annotations-collapsed");
      const commentsToggle = sidebar.querySelector(".annotation-mobile-toggle");
      commentsToggle?.setAttribute("aria-expanded", "true");
      if (commentsToggle) commentsToggle.textContent = "Hide Comments";
    }

    let target = card;
    if (replyId) {
      const replyList = card.querySelector(".annotation-reply-list");
      const toggle = card.querySelector(".annotation-replies-toggle");
      if (replyList?.hidden) {
        replyList.hidden = false;
        toggle?.setAttribute("aria-expanded", "true");
        scheduleReposition();
      }
      target = card.querySelector(`.annotation-reply[data-reply-id="${CSS.escape(replyId)}"]`) || card;
    }

    target.scrollIntoView({ behavior: "smooth", block: "center" });
    return true;
  }

  function setupReplyNotices() {

    if (topReplyNotice && bottomReplyNotice) return;

    const makeNotice = (placement) => {

      const notice = document.createElement("button");

      notice.type = "button";

      notice.className = `annotation-reply-notice annotation-reply-notice-${placement}`;

      notice.hidden = true;

      notice.addEventListener("click", () => {
        const unreadComments = currentAnnotations.filter((comment) =>
          comment.user_id !== currentUserId && !readReplyIds.has(comment.id)
        );
        const unreadReplies = currentReplies.filter((reply) => {
          const parent = currentAnnotations.find((item) => item.id === reply.parent_id);
          return parent?.user_id === currentUserId && reply.user_id !== currentUserId && !readReplyIds.has(reply.id);
        });
        const firstUnread = [...unreadComments, ...unreadReplies]
          .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))[0];
        if (!firstUnread) return;

        const isReply = Boolean(firstUnread.parent_id);
        const parent = isReply
          ? currentAnnotations.find((item) => item.id === firstUnread.parent_id)
          : firstUnread;
        const card = parent && list.querySelector(`.annotation-card[data-annotation-id="${CSS.escape(parent.id)}"]`);
        if (!card) return;

        if (isReply) {
          const toggle = card.querySelector(".annotation-replies-toggle");
          const replyList = card.querySelector(".annotation-reply-list");
          if (replyList?.hidden) {
            replyList.hidden = false;
            toggle?.setAttribute("aria-expanded", "true");
            scheduleReposition();
          }
        }

        if (isMobile()) {
          scrollToCommentCard(parent, isReply ? firstUnread.id : null);
        } else {
          scrollToAnnotation(parent);
        }

        if (isReply) {
          markRepliesRead(unreadReplies.filter((reply) => reply.parent_id === parent.id));
        } else {
          markRepliesRead([firstUnread]);
        }
      });

      return notice;

    };

    topReplyNotice = makeNotice("top");

    bottomReplyNotice = makeNotice("bottom");

    sidebar.prepend(topReplyNotice);

    sidebar.appendChild(bottomReplyNotice);

  }



  function updateReplyNotices() {

    const unreadComments = currentAnnotations.filter((comment) =>

      comment.user_id !== currentUserId && !readReplyIds.has(comment.id)

    ).length;

    const unreadReplies = currentReplies.filter((reply) => {

      const parent = currentAnnotations.find((item) => item.id === reply.parent_id);

      return parent?.user_id === currentUserId && reply.user_id !== currentUserId && !readReplyIds.has(reply.id);

    }).length;

    const unreadCount = unreadComments + unreadReplies;

    [topReplyNotice, bottomReplyNotice].forEach((notice) => {

      if (!notice) return;

      notice.hidden = unreadCount === 0;

      notice.textContent = `${unreadComments} new ${unreadComments === 1 ? "comment" : "comments"} · ${unreadReplies} new ${unreadReplies === 1 ? "reply" : "replies"} — click to view`;

      notice.setAttribute("aria-label", `${unreadComments} unread comments and ${unreadReplies} unread replies. Click to view the first one.`);

    });

    sidebar.classList.toggle("annotation-has-unread-replies", unreadCount > 0);
    document.body.classList.toggle("annotation-has-unread-replies", unreadCount > 0);

  }



  // ============================================================

  // 10. 创建评论卡片

  // ============================================================



  function createAnnotationCard(annotation) {

    const card = document.createElement("div");



    card.className = "annotation-card";

    card.dataset.annotationId = annotation.id;



    // 引用文字

    const quote = document.createElement("blockquote");

    quote.className = "annotation-card-quote";

    quote.textContent = annotation.selected_text || "";



    // 用户昵称

    const nickname = document.createElement("div");

    nickname.className = "annotation-card-nickname";

    nickname.textContent = annotation.nickname || "Guest";



    // 评论内容

    const body = document.createElement("div");

    body.className = "annotation-card-body";

    body.textContent = annotation.body || "";



    // 日期

    const date = document.createElement("div");

    date.className = "annotation-card-date";

    date.textContent = formatDate(annotation.created_at);



    card.append(quote, nickname, body, date);

    if (annotation.image_path) {

      const image = document.createElement("img");

      image.className = "annotation-attachment";

      image.alt = "Comment attachment";

      image.loading = "lazy";

      image.src = supabaseClient.storage.from(IMAGE_BUCKET).getPublicUrl(annotation.image_path).data.publicUrl;

      card.appendChild(image);

    }



    const replies = currentReplies.filter((reply) => reply.parent_id === annotation.id);

    const unreadCount = currentUserId === annotation.user_id

      ? replies.filter((reply) => reply.user_id !== currentUserId && !readReplyIds.has(reply.id)).length

      : 0;

    const thread = document.createElement("section");

    thread.className = "annotation-replies";

    const threadToggle = document.createElement("button");

    threadToggle.type = "button";

    threadToggle.className = "annotation-replies-toggle";

    threadToggle.setAttribute("aria-expanded", "false");

    threadToggle.innerHTML = `Replies (${replies.length})${unreadCount ? '<span class="annotation-unread-dot" aria-label="Unread replies"></span>' : ""}`;

    const replyList = document.createElement("div");

    replyList.className = "annotation-reply-list";

    replyList.hidden = true;

    replies.forEach((reply) => replyList.appendChild(createReplyCard(reply)));

    threadToggle.addEventListener("click", async (event) => {

      event.stopPropagation();

      const opening = replyList.hidden;

      replyList.hidden = !opening;

      threadToggle.setAttribute("aria-expanded", String(opening));

      scheduleReposition();

      if (opening && unreadCount) await markRepliesRead(replies.filter((reply) => reply.user_id !== currentUserId));

    });

    thread.appendChild(replyList);

    const replyButton = document.createElement("button");

    replyButton.type = "button";

    replyButton.className = "annotation-reply-button";

    replyButton.textContent = "Reply";

    replyButton.addEventListener("click", (event) => {

      event.stopPropagation();

      openReplyComposer(annotation, thread);

    });

    const controls = document.createElement("div");

    controls.className = "annotation-card-controls";

    controls.append(threadToggle, replyButton);

    card.append(controls, thread);



    // 评论作者和站点所有者可以看到删除按钮

    if (canDeleteAnnotation(annotation)) {

      const deleteButton = document.createElement("button");



      deleteButton.type = "button";

      deleteButton.className = "annotation-delete";

      deleteButton.textContent = "Delete";

      deleteButton.setAttribute("aria-label", "Delete your comment");



      deleteButton.addEventListener("click", async (event) => {

        event.stopPropagation();

        await deleteAnnotation(annotation.id);

      });



      card.appendChild(deleteButton);

    }



    // 点击评论卡片，滚动到对应的文章位置

    card.addEventListener("click", (event) => {

      if (event.target.closest("button, input, textarea, label")) return;



      scrollToAnnotation(annotation);

    });



    return card;

  }



  function createReplyCard(reply) {

    const item = document.createElement("article");

    item.className = "annotation-reply";
    item.dataset.replyId = reply.id;

    const author = document.createElement("strong");

    author.textContent = reply.nickname || "Guest";

    const text = document.createElement("p");

    text.textContent = reply.body || "";

    const date = document.createElement("time");

    date.textContent = formatDate(reply.created_at);

    item.append(author, text, date);

    if (reply.image_path) {

      const image = document.createElement("img");

      image.alt = "Comment attachment";

      image.loading = "lazy";

      image.src = supabaseClient.storage.from(IMAGE_BUCKET).getPublicUrl(reply.image_path).data.publicUrl;

      item.appendChild(image);

    }

    if (canDeleteAnnotation(reply)) {

      const remove = document.createElement("button");

      remove.type = "button";

      remove.className = "annotation-delete";

      remove.textContent = "Delete";

      remove.setAttribute("aria-label", "Delete your reply");

      remove.addEventListener("click", (event) => { event.stopPropagation(); deleteAnnotation(reply.id); });

      item.appendChild(remove);

    }

    return item;

  }



  async function markRepliesRead(replies) {

    const unread = replies.filter((reply) => !readReplyIds.has(reply.id));

    if (!unread.length || !currentUserId) return;

    const rows = unread.map((reply) => ({ reply_id: reply.id, user_id: currentUserId }));

    const { error } = await supabaseClient.from("annotation_reply_reads").upsert(rows, { onConflict: "reply_id,user_id", ignoreDuplicates: true });

    if (error) { console.error("[Annotations] 标记回复已读失败：", error); return; }

    unread.forEach((reply) => readReplyIds.add(reply.id));

    const parentId = unread[0]?.parent_id;

    const parentCard = parentId && list.querySelector(`.annotation-card[data-annotation-id="${CSS.escape(parentId)}"]`);

    parentCard?.querySelector(".annotation-unread-dot")?.remove();

    updateReplyNotices();

    scheduleReposition();

  }



  function openReplyComposer(parent, thread) {

    const existing = thread.querySelector(".annotation-reply-form");

    if (existing) {

      if (!isMobile()) existing.querySelector("textarea")?.focus({ preventScroll: true });

      return;

    }

    const replyForm = document.createElement("form");

    replyForm.className = "annotation-reply-form";

    const identity = document.createElement("div");

    identity.className = "annotation-reply-identity";

    const nicknameLabel = document.createElement("label");

    nicknameLabel.className = "annotation-reply-label";

    nicknameLabel.textContent = "Replying as";

    const nicknameSelect = document.createElement("select");

    nicknameSelect.className = "annotation-reply-nickname";

    nicknameSelect.setAttribute("aria-label", "Choose who is replying");

    const mainNicknameSelect = document.querySelector("#annotation-nickname, [name='nickname']");

    if (mainNicknameSelect?.tagName === "SELECT" && mainNicknameSelect.options.length) {

      Array.from(mainNicknameSelect.options).forEach((option) => {

        const copy = document.createElement("option");

        copy.value = option.value;

        copy.textContent = option.textContent;

        nicknameSelect.appendChild(copy);

      });

      nicknameSelect.value = mainNicknameSelect.value;

    } else {

      ["Lkh", "FernandoZ"].forEach((name) => {

        const option = document.createElement("option");

        option.value = name;

        option.textContent = name;

        nicknameSelect.appendChild(option);

      });

    }

    nicknameSelect.addEventListener("change", () => {

      if (nicknameSelect.value) localStorage.setItem("annotation-nickname", nicknameSelect.value);

    });

    nicknameLabel.appendChild(nicknameSelect);

    identity.appendChild(nicknameLabel);

    const input = document.createElement("textarea");

    input.required = true; input.maxLength = 5000;

    input.placeholder = isMobile() ? "Tap here to write a reply" : "Write a reply";

    input.setAttribute("aria-label", "Reply text");

    const file = document.createElement("input");

    file.type = "file"; file.accept = "image/*"; file.setAttribute("aria-label", "Attach a photo");

    file.className = "annotation-reply-photo";

    const actions = document.createElement("div");

    actions.className = "annotation-reply-actions";

    const cancel = document.createElement("button");

    cancel.type = "button"; cancel.className = "annotation-reply-cancel"; cancel.textContent = "Cancel";

    cancel.addEventListener("click", () => { replyForm.remove(); scheduleReposition(); });

    const submit = document.createElement("button");

    submit.type = "submit"; submit.className = "annotation-reply-submit"; submit.textContent = "Post reply";

    actions.append(cancel, submit);

    replyForm.append(identity, input, file, actions); thread.appendChild(replyForm);

    scheduleReposition();

    replyForm.addEventListener("submit", async (event) => {

      event.preventDefault(); submit.disabled = true;

      try { await submitAnnotation({ parent, body: input.value.trim(), file: file.files?.[0], nickname: nicknameSelect.value }); await refresh(); }

      catch (error) { console.error("[Annotations] 回复失败：", error); alert("Could not post reply. Please check your connection and permissions."); }

      finally { submit.disabled = false; }

    });

    // Avoid programmatic autofocus on mobile: opening the on-screen keyboard

    // can resize the visual viewport and immediately revoke this focus. Let

    // the user's direct tap on the textarea open and retain the keyboard.

    if (!isMobile()) input.focus({ preventScroll: true });

  }



  async function uploadImage(file) {

    if (!file) return null;

    if (!file.type.startsWith("image/")) throw new Error("Please choose an image file.");

    if (file.size > MAX_IMAGE_BYTES) throw new Error("Images must be 5 MB or smaller.");

    await ensureGuestSession();

    const path = `${currentUserId}/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9.\_-]/g, "\_")}`;

    const { error } = await supabaseClient.storage.from(IMAGE_BUCKET).upload(path, file, { contentType: file.type, upsert: false });

    if (error) throw error;

    return path;

  }



  async function submitAnnotation({ parent = null, body, file = null, anchor = null, nickname = null } = {}) {

    if (!body) throw new Error("Please enter a comment.");

    await ensureGuestSession();

    const image_path = await uploadImage(file);

    const values = parent ? {

      page_path: parent.page_path, selected_text: parent.selected_text, prefix: parent.prefix, suffix: parent.suffix,

      start_offset: parent.start_offset, end_offset: parent.end_offset, nickname: nickname || getNickname(), body,

      user_id: currentUserId, parent_id: parent.id, image_path

    } : { ...anchor, nickname: getNickname(), body, user_id: currentUserId, image_path };

    const requiredFields = parent

      ? ["page_path", "selected_text", "nickname", "body", "user_id", "parent_id"]

      : ["page_path", "selected_text", "nickname", "body", "user_id", "start_offset", "end_offset"];

    const missingFields = requiredFields.filter((field) => values[field] === undefined || values[field] === null);

    if (missingFields.length) {

      throw new Error(`Annotation payload is missing required fields: ${missingFields.join(", ")}`);

    }

    const payload = [values];

    const serializedPayload = JSON.stringify(payload);

    if (!serializedPayload || serializedPayload === "[]") {

      throw new Error("Annotation payload is empty; nothing was sent to Supabase.");

    }

    const { error } = await supabaseClient.from("annotations").insert(payload);

    if (error) throw error;

  }



  function getNickname() {

    const input = document.querySelector("#annotation-nickname, [name='nickname']");

    const value = input?.value?.trim() || "Guest";

    if (input?.tagName === "SELECT") localStorage.setItem("annotation-nickname", value);

    return value;

  }



  // ============================================================

  // 11. 滚动到对应评论位置

  // ============================================================



  function scrollToAnnotation(annotation) {

    beginScrollSync("comments");

    const root = getArticleRoot();



    if (!root) return;



    const mark = root.querySelector(

      `mark.annotation-highlight[data-annotation-id="${CSS.escape(annotation.id)}"]`

    );



    if (mark) {

      mark.scrollIntoView({

        behavior: "smooth",

        block: "center"

      });



      return;

    }



    // 如果当前高亮不存在，尝试用偏移量恢复选区

    const range = offsetToRange(

      root,

      annotation.start_offset,

      annotation.end_offset

    );



    if (range) {

      const rect = range.getBoundingClientRect();



      if (rect.height || rect.width) {

        window.scrollTo({

          top: window.scrollY + rect.top - window.innerHeight / 2,

          behavior: "smooth"

        });

      }

    }

  }



  // ============================================================

  // 12. 评论卡片定位

  // ============================================================



  function positionCards() {
    const parkedGroups = Array.from(list.querySelectorAll(".annotation-offscreen-group"));
    parkedGroups.forEach((group) => {
      const cards = Array.from(group.querySelectorAll(".annotation-card"));
      cards.forEach((card) => list.appendChild(card));
      group.remove();
    });

    list.querySelectorAll(".annotation-card").forEach((card) => {
      card.style.display = "";
      card.style.position = "relative";
      card.style.top = "auto";
      card.style.bottom = "auto";
      card.style.left = "auto";
      card.style.right = "auto";
      card.style.width = "100%";
      card.style.transform = "none";
      card.style.margin = "12px 0";
    });
    list.style.minHeight = "0";
  }


  // 13. 渲染评论列表

  // ============================================================


  

  // ============================================================



  function renderAnnotations() {
    const savedScrollY = window.scrollY;
    const savedScrollX = window.scrollX;
    const savedSidebarScrollTop = sidebar.scrollTop;
    const savedReplyForms = new Map();
    const expandedReplyIds = new Set();
    list.querySelectorAll(".annotation-card").forEach((oldCard) => {
      const annotationId = oldCard.dataset.annotationId;
      const thread = oldCard.querySelector(".annotation-replies");
      const form = thread?.querySelector(".annotation-reply-form");
      const textarea = form?.querySelector("textarea");
      if (thread?.querySelector(".annotation-reply-list")?.hidden === false) expandedReplyIds.add(annotationId);
      if (form) savedReplyForms.set(annotationId, {
        form,
        focused: document.activeElement === textarea,
        selectionStart: textarea?.selectionStart ?? null,
        selectionEnd: textarea?.selectionEnd ?? null
      });
    });

    list.replaceChildren();
    if (currentAnnotations.length === 0) {
      const empty = document.createElement("p");
      empty.className = "annotation-empty";
      empty.textContent = "No comments yet.";
      list.appendChild(empty);
      list.style.minHeight = "0";
      requestAnimationFrame(() => {
        window.scrollTo(savedScrollX, savedScrollY);
        sidebar.scrollTop = savedSidebarScrollTop;
      });
      return;
    }

    currentAnnotations.forEach((annotation) => {
      const card = createAnnotationCard(annotation);
      list.appendChild(card);
      if (expandedReplyIds.has(annotation.id)) {
        const replyList = card.querySelector(".annotation-reply-list");
        const toggle = card.querySelector(".annotation-replies-toggle");
        if (replyList) replyList.hidden = false;
        toggle?.setAttribute("aria-expanded", "true");
      }
      const saved = savedReplyForms.get(annotation.id);
      if (!saved) return;
      const thread = card.querySelector(".annotation-replies");
      const replyList = thread?.querySelector(".annotation-reply-list");
      const toggle = thread?.querySelector(".annotation-replies-toggle");
      if (!thread) return;
      thread.appendChild(saved.form);
      if (saved.form) {
        replyList.hidden = false;
        toggle?.setAttribute("aria-expanded", "true");
      }
      if (saved.focused) {
        const textarea = saved.form.querySelector("textarea");
        requestAnimationFrame(() => {
          textarea?.focus({ preventScroll: true });
          if (textarea && saved.selectionStart !== null) {
            textarea.setSelectionRange(saved.selectionStart, saved.selectionEnd);
          }
        });
      }
    });

    requestAnimationFrame(() => {
      window.scrollTo(savedScrollX, savedScrollY);
      sidebar.scrollTop = savedSidebarScrollTop;
      const root = getArticleRoot();
      if (root) positionCards(root);
    });
  }


  // 14. 更新评论显示与布局

  // ============================================================


  function updateAnnotationLayout() {

    const contentSection = document.querySelector(

      "body > main > section.content"

    );



    if (!contentSection || !sidebar) return;



    if (isMobile()) {

      // 移动端：将评论栏放在文章后面

      if (sidebar.previousElementSibling !== contentSection) {

        contentSection.insertAdjacentElement("afterend", sidebar);

      }



      // 不使用桌面端定位

      sidebar.style.position = "relative";

      sidebar.style.top = "auto";

      sidebar.style.right = "auto";

      sidebar.style.bottom = "auto";

      sidebar.style.left = "auto";

    } else {

      // 桌面端：恢复评论栏原始 DOM 位置

      if (originalSidebarParent) {

        if (

          originalSidebarNextSibling &&

          originalSidebarNextSibling.parentNode === originalSidebarParent

        ) {

          originalSidebarParent.insertBefore(

            sidebar,

            originalSidebarNextSibling

          );

        } else {

          originalSidebarParent.appendChild(sidebar);

        }

      }



      // 桌面端具体位置由 CSS 控制

      sidebar.style.position = "";

      sidebar.style.top = "";

      sidebar.style.right = "";

      sidebar.style.bottom = "";

      sidebar.style.left = "";

      syncSidebarWidth();

    }

  }



  function clampSidebarWidth(width) {

    const viewportLimit = Math.max(MIN_SIDEBAR_WIDTH, window.innerWidth - 24);

    return Math.round(Math.min(MAX_SIDEBAR_WIDTH, viewportLimit, Math.max(MIN_SIDEBAR_WIDTH, width)));

  }



  function syncSidebarWidth(save = false) {

    if (isMobile()) return;

    const width = clampSidebarWidth(sidebar.getBoundingClientRect().width || MIN_SIDEBAR_WIDTH);

    document.documentElement.style.setProperty("--annotation-width", `${width}px`);

    if (save) {

      try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width)); } catch { /* Storage may be disabled. */ }

    }

    scheduleReposition();

  }



  function setSidebarWidth(width, save = true) {

    if (isMobile()) return;

    const nextWidth = clampSidebarWidth(width);

    document.documentElement.style.setProperty("--annotation-width", `${nextWidth}px`);

    if (save) {

      try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(nextWidth)); } catch { /* Storage may be disabled. */ }

    }

    scheduleReposition();

  }



  function setupSidebarResize() {

    let initialWidth = MIN_SIDEBAR_WIDTH;

    try {

      const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));

      if (Number.isFinite(saved) && saved >= MIN_SIDEBAR_WIDTH) initialWidth = saved;

    } catch { /* Use the default width when storage is unavailable. */ }

    document.documentElement.style.setProperty("--annotation-width", `${clampSidebarWidth(initialWidth)}px`);



    let handle = sidebar.querySelector(".annotation-sidebar-resizer");

    if (!handle) {

      handle = document.createElement("div");

      handle.className = "annotation-sidebar-resizer";

      handle.setAttribute("role", "separator");

      handle.setAttribute("aria-orientation", "vertical");

      handle.setAttribute("aria-label", "Resize comments sidebar");

      handle.setAttribute("tabindex", "0");

      sidebar.prepend(handle);



      let dragStartX = 0;

      let dragStartWidth = 0;

      handle.addEventListener("pointerdown", (event) => {

        if (isMobile() || event.button !== 0) return;

        event.preventDefault();

        dragStartX = event.clientX;

        dragStartWidth = sidebar.getBoundingClientRect().width;

        handle.setPointerCapture(event.pointerId);

        sidebar.classList.add("annotation-sidebar-resizing");

      });

      handle.addEventListener("pointermove", (event) => {

        if (!handle.hasPointerCapture(event.pointerId)) return;

        // The sidebar is fixed to the right edge: dragging its left edge left expands it.

        setSidebarWidth(dragStartWidth + dragStartX - event.clientX, false);

      });

      const finishResize = (event) => {

        if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);

        sidebar.classList.remove("annotation-sidebar-resizing");

        syncSidebarWidth(true);

      };

      handle.addEventListener("pointerup", finishResize);

      handle.addEventListener("pointercancel", finishResize);

      handle.addEventListener("keydown", (event) => {

        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;

        event.preventDefault();

        const direction = event.key === "ArrowLeft" ? 1 : -1;

        setSidebarWidth(sidebar.getBoundingClientRect().width + direction * (event.shiftKey ? 50 : 20));

      });

    }



    if (typeof ResizeObserver === "function") {

      sidebarResizeObserver = new ResizeObserver(() => {

        if (!isMobile()) syncSidebarWidth(true);

      });

      sidebarResizeObserver.observe(sidebar);

    }

  }



  // ============================================================

  // 15. 添加 Show / Hide Comments 按钮

  // ============================================================



  function setupCommentsToggle() {

    const header = sidebar.querySelector(".annotation-header");



    if (!header) {

      console.warn(

        "[Annotations] 找不到 .annotation-header，无法添加显示/隐藏按钮。"

      );

      return;

    }



    // 防止重复创建按钮

    if (header.querySelector(".annotation-mobile-toggle")) {

      return;

    }



    const toggleButton = document.createElement("button");



    toggleButton.type = "button";

    toggleButton.className = "annotation-mobile-toggle";

    toggleButton.textContent = "Hide Comments";

    toggleButton.setAttribute("aria-expanded", "true");



    toggleButton.addEventListener("click", () => {

      const collapsed = sidebar.classList.toggle("annotations-collapsed");



      toggleButton.textContent = collapsed

        ? "Show Comments"

        : "Hide Comments";



      toggleButton.setAttribute(

        "aria-expanded",

        String(!collapsed)

      );

    });



    header.appendChild(toggleButton);

  }



  // ============================================================

  // 16. 删除自己的评论

  // ============================================================



  function canDeleteAnnotation(annotation) {
    return Boolean(currentUserId && annotation && (
      annotation.user_id === currentUserId || currentUserEmail === SITE_OWNER_EMAIL
    ));
  }

  async function deleteAnnotation(annotationId) {
    const annotation = [...currentAnnotations, ...currentReplies].find(item => item.id === annotationId);
    if (!annotation) return;
    if (!canDeleteAnnotation(annotation)) {
      alert("You can only delete your own comments. The site owner can remove comments from the site.");
      return;
    }
    if (!window.confirm("Are you sure you want to delete this comment?")) return;
    try {
      let deletion = supabaseClient.from("annotations").delete().eq("id", annotationId);
      if (annotation.user_id === currentUserId) deletion = deletion.eq("user_id", currentUserId);
      const { error } = await deletion;
      if (error) throw error;
      await refresh();
    } catch (error) {
      console.error("[Annotations] 删除评论失败：", error);
      alert("Could not delete the comment: " + (error.message || "Please check your connection and database permissions."));
    }
  }

    // 17. 选中文字并打开评论对话框

  // ============================================================



  function setupTextSelection() {

    document.addEventListener("mouseup", handleTextSelection);

    document.addEventListener("touchend", handleTextSelection);

  }



  function handleTextSelection() {

    if (!dialog || !form) return;



    const root = getArticleRoot();



    if (!root) return;



    const selection = window.getSelection();



    if (!selection || selection.isCollapsed) return;



    const text = selection.toString().trim();



    if (!text) return;



    const range = selection.getRangeAt(0);



    // 只允许选择文章正文，不允许选择评论栏或其他界面

    if (!root.contains(range.commonAncestorContainer)) {

      return;

    }



    if (

      range.commonAncestorContainer.parentElement?.closest(

        "#annotation-sidebar"

      )

    ) {

      return;

    }



    const startOffset = pointToOffset(

      root,

      range.startContainer,

      range.startOffset

    );



    const endOffset = pointToOffset(

      root,

      range.endContainer,

      range.endOffset

    );



    if (

      startOffset === null ||

      endOffset === null ||

      endOffset <= startOffset

    ) {

      return;

    }



    selectedRange = {

      startOffset,

      endOffset,

      range: range.cloneRange()

    };



    selectedText = text;



    openAnnotationDialog(text);

  }



  function openAnnotationDialog(text) {

    if (!dialog) return;



    const quoteElement =

      dialog.querySelector("#annotation-selected-text") ||

      dialog.querySelector("[name='selected_text']") ||

      dialog.querySelector(".annotation-selected-text");



    if (quoteElement) {

      quoteElement.textContent = text;

    }



    if (typeof dialog.showModal === "function") {

      if (!dialog.open) {

        dialog.showModal();

      }

    } else {

      dialog.style.display = "block";

    }

  }



  function closeAnnotationDialog() {

    if (!dialog) return;



    if (typeof dialog.close === "function" && dialog.open) {

      dialog.close();

    } else {

      dialog.style.display = "none";

    }

  }



  // ============================================================

  // 18. 提交新评论

  // ============================================================



  function setupAnnotationForm() {

    if (!form) {

      console.warn("[Annotations] 找不到 #annotation-form。");

      return;

    }



    form.addEventListener("submit", async (event) => {

      event.preventDefault();



      if (!selectedRange || !selectedText) {

        alert("Please select some text in the article first.");

        return;

      }



      const nicknameInput =

        form.querySelector("#annotation-nickname") ||

        form.querySelector("[name='nickname']");



      const bodyInput =

        form.querySelector("#annotation-body") ||

        form.querySelector("[name='body']");



      if (!bodyInput) {

        console.error(

          "[Annotations] 找不到评论内容输入框。请检查表单中是否有 #annotation-body 或 name='body'。"

        );

        return;

      }



      const nickname = nicknameInput

        ? nicknameInput.value.trim()

        : "";



      const body = bodyInput.value.trim();



      if (!body) {

        alert("Please enter a comment.");

        bodyInput.focus();

        return;

      }



      const imageInput = form.querySelector("#annotation-image, [name='image']");

      const imageFile = imageInput?.files?.[0] || null;



      try {

        await ensureGuestSession();



        const root = getArticleRoot();



        if (!root) {

          throw new Error("找不到文章正文。");

        }



        const startOffset = selectedRange.startOffset;

        const endOffset = selectedRange.endOffset;



        // 取选区前后的文字，帮助之后识别选区

        const articleText = root.textContent || "";



        const prefix = articleText.slice(

          Math.max(0, startOffset - 50),

          startOffset

        );



        const suffix = articleText.slice(

          endOffset,

          endOffset + 50

        );



        await submitAnnotation({ body, file: imageFile, anchor: {

            page_path: getCurrentPagePath(),

            selected_text: selectedText,

            prefix,

            suffix,

            start_offset: startOffset,

            end_offset: endOffset,

          }});



        form.reset();



        closeAnnotationDialog();



        selectedRange = null;

        selectedText = "";



        window.getSelection()?.removeAllRanges();



        await refresh();

      } catch (error) {

        console.error("[Annotations] 提交评论失败：", error);



        alert(

          "Could not submit your comment. Please try again."

        );

      }

    });



    const nicknameInput = form.querySelector("#annotation-nickname, [name='nickname']");

    if (nicknameInput?.tagName === "SELECT") {

      const saved = localStorage.getItem("annotation-nickname");

      if (saved && Array.from(nicknameInput.options).some((option) => option.value === saved)) nicknameInput.value = saved;

      nicknameInput.addEventListener("change", () => localStorage.setItem("annotation-nickname", nicknameInput.value));

    }



    // 支持表单内的取消按钮

    const cancelButton =

      form.querySelector("#annotation-cancel") ||

      form.querySelector("[data-annotation-cancel]");



    if (cancelButton) {

      cancelButton.addEventListener("click", (event) => {

        event.preventDefault();



        closeAnnotationDialog();



        selectedRange = null;

        selectedText = "";



        window.getSelection()?.removeAllRanges();

      });

    }

  }



  // ============================================================

  // 19. 刷新当前页面的评论

  // ============================================================



  let refreshPromise = null;
  let refreshQueued = false;

  async function refresh() {
    if (refreshPromise) {
      refreshQueued = true;
      return refreshPromise;
    }
    refreshPromise = (async () => {
      do {
        refreshQueued = false;
        const root = getArticleRoot();
        if (!root) return;
        const nextPagePath = getCurrentPagePath();
        if (currentPagePath !== nextPagePath) {
          lastScrollSyncedAnnotationId = null;
          lastArticleSyncedAnnotationId = null;
        }
        currentPagePath = nextPagePath;
        try {
          await ensureGuestSession();
          subscribeToPageChanges(currentPagePath);
          await loadAnnotations(currentPagePath);
          setAnnotationLoadStatus("");
          renderAnnotations();
          applyHighlights();
          setupHighlightCommentNavigation();
          updateReplyNotices();
          await new Promise(resolve => requestAnimationFrame(resolve));
          const currentRoot = getArticleRoot();
          if (currentRoot) positionCards(currentRoot);
        } catch (error) {
          console.error("[Annotations] 刷新失败：", error);
          setAnnotationLoadStatus(`评论暂时无法加载（${error.message || error}）。数据库记录没有因此删除。`);
        }
      } while (refreshQueued);
    })().finally(() => { refreshPromise = null; });
    return refreshPromise;
  }


  // Keep comments and replies in sync across open browsers.
  function subscribeToPageChanges(pagePath) {
    if (realtimeChannel && realtimePagePath === pagePath) return;
    if (realtimeChannel) {
      supabaseClient.removeChannel(realtimeChannel);
      realtimeChannel = null;
    }
    realtimePagePath = pagePath;
    realtimeChannel = supabaseClient
      .channel(`annotations:${pagePath}`)
      .on("postgres_changes", {
        event: "*",
        schema: "public",
        table: "annotations",
        filter: `page_path=eq.${pagePath}`
      }, () => {
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => refresh(), 120);
      })
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.warn("[Annotations] Realtime unavailable; live updates may be delayed.");
        }
      });
  }
  // 20. 调整布局

  // ============================================================



  function scheduleReposition() {

    if (repositionTimer) {

      clearTimeout(repositionTimer);

    }



    repositionTimer = setTimeout(() => {

      const root = getArticleRoot();



      if (root) {

        positionCards(root);

      }

    }, 100);

  }



  function initializeAnnotationLayout() {

    setupSidebarResize();

    setupReplyNotices();

    updateAnnotationLayout();

    setupCommentsToggle();

  }



  // ============================================================

  // 21. 监听窗口、滚动和 Docsify 路由变化

  // ============================================================



  window.addEventListener("resize", () => {

    updateAnnotationLayout();

    scheduleReposition();

  });



  window.addEventListener("scroll", scheduleReposition, {

    passive: true

  });



  window.addEventListener("hashchange", () => {

    if (refreshTimer) {

      clearTimeout(refreshTimer);

    }



    refreshTimer = setTimeout(async () => {

      updateAnnotationLayout();



      await refresh();



      setupCommentsToggle();

    }, 150);

  });



  // ============================================================

  // 22. 初始化

  // ============================================================



  setupTextSelection();

  setupAnnotationForm();

  initializeAnnotationLayout();



  // 供外部脚本调用

  supabaseClient.auth.onAuthStateChange((_event, session) => {
    currentUserId = session?.user?.id || null;
    currentUserEmail = session?.user?.email?.toLowerCase() || "";
    setTimeout(() => refresh(), 0);
  });

  function beginScrollSync(source) {
    syncLockSource = source;
    syncLockUntil = Date.now() + 1200;
  }

  function markUserScroll(source) {
    userScrollSource = source;
    userScrollAt = Date.now();
    syncLockSource = null;
  }

  function isRecentUserScroll(source) {
    return userScrollSource === source && Date.now() - userScrollAt < 900;
  }

  function findVisibleCommentForArticle() {
    const root = getArticleRoot();
    if (!root) return null;
    const targetY = window.innerHeight * 0.38;
    let closest = null;
    currentAnnotations.forEach((annotation) => {
      const range = offsetToRange(root, annotation.start_offset, annotation.end_offset);
      if (!range) return;
      const rect = range.getBoundingClientRect();
      if (!rect.height && !rect.width) return;
      const distance = targetY < rect.top ? rect.top - targetY : targetY > rect.bottom ? targetY - rect.bottom : 0;
      if (!closest || distance < closest.distance) closest = { annotation, distance };
    });
    return closest?.annotation || null;
  }

  function scrollCommentCardIntoView(annotation) {
    const card = list.querySelector(`.annotation-card[data-annotation-id="${CSS.escape(annotation.id)}"]`);
    if (!card) return;
    const header = sidebar.querySelector(".annotation-header");
    const headerBottom = header ? header.getBoundingClientRect().bottom : sidebar.getBoundingClientRect().top;
    const cardRect = card.getBoundingClientRect();
    const targetTop = sidebar.scrollTop + cardRect.top - headerBottom - 12;
    beginScrollSync("article");
    sidebar.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  }

  function handleArticleScroll() {
    if (isMobile() || currentPagePath !== getCurrentPagePath()) return;
    if (isRecentUserScroll("comments") || (syncLockSource === "comments" && Date.now() < syncLockUntil)) return;
    if (articleScrollSyncTimer) clearTimeout(articleScrollSyncTimer);
    articleScrollSyncTimer = setTimeout(() => {
      const annotation = findVisibleCommentForArticle();
      if (!annotation) return;
      const card = list.querySelector(`.annotation-card[data-annotation-id="${CSS.escape(annotation.id)}"]`);
      if (!card) return;
      const header = sidebar.querySelector(".annotation-header");
      const headerBottom = header ? header.getBoundingClientRect().bottom : sidebar.getBoundingClientRect().top;
      const cardRect = card.getBoundingClientRect();
      const visible = cardRect.top >= headerBottom && cardRect.bottom <= sidebar.getBoundingClientRect().bottom;
      if (annotation.id === lastArticleSyncedAnnotationId && visible) return;
      lastArticleSyncedAnnotationId = annotation.id;
      scrollCommentCardIntoView(annotation);
    }, 100);
  }

  sidebar.addEventListener("scroll", () => {
    if (isMobile() || currentPagePath !== getCurrentPagePath()) return;
    if (isRecentUserScroll("article") || (syncLockSource === "article" && Date.now() < syncLockUntil)) return;
    if (commentScrollSyncTimer) clearTimeout(commentScrollSyncTimer);
    commentScrollSyncTimer = setTimeout(() => {
      const header = sidebar.querySelector(".annotation-header");
      const anchorLine = header ? header.getBoundingClientRect().bottom + 24 : sidebar.getBoundingClientRect().top + 24;
      const cards = Array.from(list.querySelectorAll(".annotation-card"));
      const visible = cards
        .map(card => ({ card, rect: card.getBoundingClientRect() }))
        .filter(item => item.rect.bottom > anchorLine && item.rect.top < sidebar.getBoundingClientRect().bottom)
        .sort((a, b) => Math.abs(a.rect.top - anchorLine) - Math.abs(b.rect.top - anchorLine))[0];
      const annotation = visible && currentAnnotations.find(item => item.id === visible.card.dataset.annotationId);
      if (!annotation || annotation.id === lastScrollSyncedAnnotationId) return;
      lastScrollSyncedAnnotationId = annotation.id;
      scrollToAnnotation(annotation);
    }, 100);
  }, { passive: true });

  sidebar.addEventListener("wheel", () => markUserScroll("comments"), { passive: true });
  sidebar.addEventListener("touchstart", () => markUserScroll("comments"), { passive: true });
  sidebar.addEventListener("pointerdown", () => markUserScroll("comments"), { passive: true });
  window.addEventListener("wheel", event => { if (!sidebar.contains(event.target)) markUserScroll("article"); }, { passive: true });
  window.addEventListener("touchstart", event => { if (!sidebar.contains(event.target)) markUserScroll("article"); }, { passive: true });
  window.addEventListener("pointerdown", event => { if (!sidebar.contains(event.target)) markUserScroll("article"); }, { passive: true });
  // Docsify's desktop Vue theme scrolls `.content` (a fixed panel), not window.
  // Capture scroll events on descendants so article scrolling triggers sync too.
  document.addEventListener("scroll", (event) => {
    if (event.target === sidebar || sidebar.contains(event.target)) return;
    handleArticleScroll();
  }, { passive: true, capture: true });
  // Keep window scrolling supported for layouts where the document is the scroller.
  window.addEventListener("scroll", handleArticleScroll, { passive: true });

  window.annotationSystem = {

    refresh,

    updateAnnotationLayout

  };



  // 等待 Docsify 渲染文章

  setTimeout(async () => {

    updateAnnotationLayout();

    await refresh();

  }, 100);

})();
