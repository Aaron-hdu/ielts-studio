function writingDay(timestamp) {
    const d = new Date(timestamp);
    return [d.getFullYear(), String(d.getMonth()+1).padStart(2,"0"), String(d.getDate()).padStart(2,"0")].join("-");
}

function libraryEntries(samples) {
    const catalog = new Map(bank.map(q => [q.id, q]));
    const examples = new Map();
    for (const sample of samples || []) {
        const key = sample.sid + "/" + sample.question.id;
        if (!examples.has(key)) examples.set(key, []);
        examples.get(key).push(sample);
    }
    return writingRecords().flatMap(record => {
        const date = record.drafts ? record.date : writingDay(record.started);
        const questions = record.drafts ? [historicalQuestion(record)] : record.questions;
        return questions.flatMap(question => {
            const id = question.id || record.question;
            const key = record.id + "/" + id;
            const entries = samples ? examples.get(key) || [] : [null];
            return entries.map((sample, index) => {
                const q = {...catalog.get(id), ...question, ...sample?.question};
                if (record.drafts) q.title = question.title;
                const mock = questions.length === 2;
                const taskQuery = mock && q.task === 2 ? "?task=2" : "";
                const route = record.drafts ? "#archive/" + record.id :
                    "#" + (record.finished ? "report" : "exam") + "/" + record.id + taskQuery;
                return {
                    key:key + "/" + index, date, record, q, sample, mock, route,
                    kind:q.study_type || "待归类", topics:q.topics?.length ? q.topics : ["未分类"]
                };
            });
        });
    });
}

function recordListing(entries) {
    const groups = new Map();
    for (const entry of entries) {
        if (!groups.has(entry.record.id)) groups.set(entry.record.id, []);
        groups.get(entry.record.id).push(entry);
    }
    return Array.from(groups.values(), group => {
        const {record, date, mock} = group[0];
        const time = record.drafts ? "" : new Date(record.started).toLocaleTimeString("zh-CN", {hour:"2-digit", minute:"2-digit",hour12:false});
        const info = record.drafts ? record.drafts.length + " 份稿件" :
            [time, mock ? "完整模考" : record.parent ? "重写" : "专项练习", (mock ? "共 " : "") + record.words + " 词"].join(" · ");
        return `<article class="writing-group">
            <div class="writing-when"><time>${esc(date)}</time><small>${esc(info)}</small></div>
            <div class="writing-tasks">${group.map(({q,kind,topics,route}) => {
                const graded = record.graded_questions?.includes(q.id);
                const status = record.drafts ? "历史练习" : !record.finished ? "草稿" : graded ? "已批改" : "已交卷";
                return `<a href="${esc(route)}" class="writing-task">
                    <span><b>${esc(reportTitle(q))}</b><small>${esc([kind,...topics].join(" · "))}</small></span>
                    <span class="inline">${tag(status,graded ? "green" : "")}${icon("chev")}</span></a>`;
            }).join("")}</div></article>`;
    }).join("");
}

async function showModelQuestion(panel, q) {
    const legacy = q.mode === "link" && !q.prompt_source;
    if (legacy) {
        try {
            const full = await api("questions/" + encodeURIComponent(q.id) + "/preview");
            if (!panel.isConnected) return;
            Object.assign(q,full);
            panel.innerHTML = reportQuestion(q);
        } catch {
            // Keep the archived wording and source link when the source is unavailable.
        }
    }
    const figure = $(".figure",panel);
    if (!figure) return;
    figure.onclick = () => figure.classList.toggle("expanded");
    function showMissing() {
        figure.replaceWith(document.createTextNode(q.source ? "暂时无法显示配图，可打开原题来源查看。" : "暂时无法显示配图。"));
    }
    figure.onerror = showMissing;
    if (figure.complete && !figure.naturalWidth) showMissing();
}

function modelReader(root, entries, params, remember) {
    let current = Math.max(0, entries.findIndex(entry => entry.key === params.get("read")));
    root.innerHTML = `<div class="model-layout">
        <nav class="model-list" aria-label="范文目录">${entries.map(({q,date,mock,record,sample},i) => `
            <button data-index="${i}"><small>${esc(paperName(q))} · Task ${q.task}</small>
                <b>${esc(q.title)}</b>
                <span>${esc(date)}${sample.version ? " · " + esc(sample.version) : mock ? " · 完整模考" : record.parent ? " · 重写" : ""}</span></button>`).join("")}</nav>
        <article class="panel model-paper"></article></div>`;
    const list = $(".model-list",root), paper = $(".model-paper",root);
    function show(index, scroll) {
        const {q,sample,route,kind,topics,key} = entries[index];
        current = index;
        params.set("read",key);
        remember();
        list.querySelector("[aria-current]")?.removeAttribute("aria-current");
        const selected = list.children[index];
        selected.setAttribute("aria-current","true");
        const box = list.getBoundingClientRect(), item = selected.getBoundingClientRect();
        if (item.top < box.top || item.bottom > box.bottom) list.scrollTop += item.top - box.top;
        if (item.left < box.left || item.right > box.right) list.scrollLeft += item.left - box.left;
        paper.innerHTML = `<div class="row between model-nav"><span class="meta">${esc(paperName(q))} · Task ${q.task}</span>
            <div class="inline">${button("上一篇","previousModel")}<span class="meta">${index+1} / ${entries.length}</span>${button("下一篇","nextModel")}</div></div>
            <h2>${esc(q.title)}</h2>
            <div class="model-meta">${[kind,...topics].map(t=>tag(t)).join("")}</div>
            <div class="model-question">${reportQuestion(q)}</div>
            <div class="row between"><h3>${esc(sample.version || "提升版范文")}</h3>
            <span class="meta">${wordCount(sample.rewrite)} 词</span></div>
            <div lang="en" class="essaytext model-text">${highlightedRewrite(sample)}</div>
            <div class="row between model-footer"><a class="blocklink" href="${esc(route)}">查看写作记录 ${icon("arrow")}</a>
            ${index+1 < entries.length ? button("下一篇","readNext",false,"arrow") : ""}</div>`;
        showModelQuestion($(".model-question",paper),q);
        const readNext = $("#readNext",paper);
        if (readNext) {
            readNext.setAttribute("aria-label","读下一篇范文");
            readNext.onclick = () => show(current+1,true);
        }
        const prev = $("#previousModel",paper), next = $("#nextModel",paper);
        prev.disabled = index === 0;
        next.disabled = index === entries.length - 1;
        prev.onclick = () => show(current-1,true);
        next.onclick = () => show(current+1,true);
        if (scroll && paper.getBoundingClientRect().top < 0) paper.scrollIntoView({block:"start"});
    }
    list.onclick = event => {
        const choice = event.target.closest("[data-index]");
        if (choice) show(Number(choice.dataset.index),true);
    };
    show(current,false);
}

async function writingLibrary(page,params) {
    const reading = page === "models";
    const route = location.hash;
    const entries = libraryEntries(reading ? await api("models") : null);
    if (location.hash !== route) return;
    const title = reading ? "范文专区" : "写作记录";
    const days = [...new Set(entries.map(e=>e.date))].sort().reverse();
    const kinds = [...new Set(entries.map(e=>e.kind))].sort();
    const topics = [...new Set(entries.flatMap(e=>e.topics))].sort();
    function select(name, label, options) {
        const selected = params.get(name);
        if (selected && !options.includes(selected)) options.push(selected);
        return `<select name="${name}" aria-label="${label}"><option value="">${label}</option>${options.map(value=>
            `<option value="${esc(value)}">${esc(value)}</option>`).join("")}</select>`;
    }
    const filterControls = `<div class="writing-selects">
        ${select("date","全部日期",["日期范围",...days])}
        ${select("kind","全部题型",kinds)}
        ${select("topic","全部话题",topics)}
        <button type="button" class="soft" id="clearWriting">重置筛选</button>
        </div>
        <div class="writing-dates"><label>从 <input class="field" type="date" name="from"></label>
            <label>至 <input class="field" type="date" name="to"></label></div>`;
    const filtersActive = ["date","kind","topic"].some(name=>params.has(name));
    main.innerHTML = topbar(title) + heading(reading ? "Model essays" : "Writing archive",title) +
        `<form class="writing-filters">
        <div class="row between">
            <div class="chips">${["全部","Task 1","Task 2"].map((label,i)=>
                `<button type="button" class="chip" data-task="${i || ""}">${label}</button>`).join("")}
                <label class="mock-only"><input type="checkbox" name="mock"> 只看完整模考</label></div>
            <a class="blocklink" id="switchLibrary"></a>
        </div>
        ${reading ? `<details class="reading-filters" ${filtersActive?"open":""}><summary>日期、题型与话题筛选</summary>${filterControls}</details>` : filterControls}
        </form><div class="writing-count meta" role="status"></div><div id="writingResults"></div>`;
    const form = $(".writing-filters"), fields = form.elements, results = $("#writingResults");
    const count = $(".writing-count");
    const remember = () => {
        const search = params.toString();
        history.replaceState(null,"","#" + page + (search ? "?" + search : ""));
    };
    function render() {
        for (const control of form.querySelectorAll("[name]")) {
            if (control.type === "checkbox") control.checked = params.has(control.name);
            else control.value = params.get(control.name) || "";
        }
        const task = params.get("task") || "";
        for (const chip of form.querySelectorAll("[data-task]")) {
            const active = chip.dataset.task === task;
            chip.classList.toggle("on",active);
            chip.setAttribute("aria-pressed",String(active));
        }
        const summary = $(".reading-filters summary",form);
        if (summary) {
            const chosen = [fields.date.value,fields.kind.value,fields.topic.value].filter(Boolean);
            summary.textContent = chosen.length ? chosen.join(" · ") : "日期、题型与话题筛选";
        }
        const range = fields.date.value === "日期范围";
        $(".writing-dates",form).hidden = !range;
        const from = range ? fields.from.value : fields.date.value;
        const to = range ? fields.to.value : fields.date.value;
        const matches = entries.filter(e =>
            (!task || String(e.q.task) === task) && (!fields.mock.checked || e.mock) &&
            (!from || e.date >= from) && (!to || e.date <= to) &&
            (!fields.kind.value || e.kind === fields.kind.value) &&
            (!fields.topic.value || e.topics.includes(fields.topic.value)));
        const link = $("#switchLibrary",form);
        const shared = new URLSearchParams(params);
        shared.delete("read");
        link.href = (reading ? "#history" : "#models") + (shared.size ? "?" + shared : "");
        link.innerHTML = (reading ? "写作记录" : "范文专区") + " " + icon("arrow");
        count.textContent = reading ? matches.length + " 篇范文" :
            new Set(matches.map(e=>e.record.id)).size + " 次写作 · " + matches.length + " 篇作文";
        if (!matches.length) {
            const message = from && to && from > to ? "开始日期应早于或等于结束日期。" :
                entries.length ? "试试调整日期、题型或话题。" : reading ? "完成写作并生成批改报告后，即可在这里阅读范文。" : "在题库里选一道题，开始第一次写作。";
            results.innerHTML = empty(reading ? "暂无匹配的范文" : "暂无匹配的记录",message,"book");
        } else if (reading) {
            modelReader(results,matches,params,remember);
        } else {
            results.innerHTML = '<div class="listbox">' + recordListing(matches) + '</div>';
        }
        remember();
    }
    function change(key,value) {
        if (value) params.set(key,value);
        else params.delete(key);
        if (key === "date") {
            params.delete("from");
            params.delete("to");
        }
        params.delete("read");
        render();
    }
    form.onchange = e => {
        const input = e.target;
        change(input.name, input.type === "checkbox" ? (input.checked ? "1" : "") : input.value);
    };
    form.querySelectorAll("[data-task]").forEach(chip=>chip.onclick=()=>change("task",chip.dataset.task));
    $("#clearWriting").onclick=()=>{params = new URLSearchParams();render()};
    render();
}
