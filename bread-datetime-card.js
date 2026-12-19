const DIAL_SIZE = 240;
const CENTER = DIAL_SIZE / 2; // 120
const R_OUTER = 90;
const R_INNER = 56;
const RING_THRESHOLD = (R_OUTER + R_INNER) / 2; // 73
const CENTER_DEADZONE = 20;

class BreadDatetimeCard extends HTMLElement {
  static getConfigForm() {
    return {
      schema: [
        {
          name: "entity",
          required: true,
          selector: { entity: { domain: "input_datetime" } },
        },
        {
          name: "name",
          selector: { text: {} },
        },
        {
          name: "icon",
          selector: { icon: {} },
        },
        {
          type: "grid",
          name: "",
          schema: [
            {
              name: "time_format",
              selector: {
                select: {
                  mode: "dropdown",
                  options: [
                    { value: "auto", label: "Auto (User Profile)" },
                    { value: "24", label: "24-Hour (Dual Ring)" },
                    { value: "12", label: "12-Hour (AM / PM)" },
                  ],
                },
              },
            },
            {
              name: "minute_step",
              selector: {
                number: { min: 1, max: 30, mode: "box" },
              },
            },
          ],
        },
        {
          name: "auto_advance",
          selector: { boolean: {} },
        },
      ],
    };
  }

  static getStubConfig(hass) {
    const entities = Object.keys(hass?.states || {}).filter((id) =>
      id.startsWith("input_datetime.")
    );
    return {
      entity: entities[0] || "",
      time_format: "auto",
      minute_step: 1,
      auto_advance: true,
    };
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._mode = "hour"; // "hour" | "minute"
    this._isDragging = false;
    this._holdSyncUntil = 0;
    this._calendarOpen = false;
    this._structureKey = null;

    this._hour = 7;
    this._minute = 30;
    this._year = 2026;
    this._month = 1; // 1-12
    this._day = 1;
    this._viewYear = 2026;
    this._viewMonth = 1;
  }

  setConfig(config) {
    if (!config || !config.entity) {
      throw new Error("Please define an input_datetime entity.");
    }
    if (!config.entity.startsWith("input_datetime.")) {
      throw new Error("Entity must belong to the input_datetime domain.");
    }

    const rawStep = Number(config.minute_step);
    const minuteStep =
      Number.isFinite(rawStep) && rawStep >= 1 && rawStep <= 30
        ? Math.round(rawStep)
        : 1;

    this.config = {
      time_format: "auto",
      auto_advance: true,
      ...config,
      minute_step: minuteStep,
    };

    this._structureKey = null;
    if (this._hass) {
      this._render();
    }
  }

  set hass(hass) {
    this._hass = hass;
    if (!this.config) return;
    this._render();
  }

  _render() {
    const hass = this._hass;
    const entityId = this.config.entity;
    const stateObj = hass?.states?.[entityId];

    if (
      !stateObj ||
      stateObj.state === "unavailable" ||
      stateObj.state === "unknown"
    ) {
      const errKey = `unavailable:${stateObj ? stateObj.state : "missing"}`;
      if (this._structureKey !== errKey) {
        this._structureKey = errKey;
        this._renderUnavailable(stateObj);
      }
      return;
    }

    const hasDate = Boolean(stateObj.attributes.has_date);
    const hasTime = Boolean(stateObj.attributes.has_time);
    const is24h = this._resolveIs24h();
    const lang = this._getLocaleLanguage();
    const firstDow = this._getFirstDayOfWeek();

    if (hasDate && !hasTime) {
      this._calendarOpen = true;
    }

    const nextKey = `${hasDate}|${hasTime}|${is24h}|${this.config.minute_step}|${lang}|${firstDow}`;
    const needsRebuild = this._structureKey !== nextKey;

    if (!this._isDragging && Date.now() > this._holdSyncUntil) {
      this._syncStateValues(stateObj);
    }

    if (needsRebuild) {
      this._structureKey = nextKey;
      this._viewYear = this._year;
      this._viewMonth = this._month;
      this._buildCardDOM(stateObj, { hasDate, hasTime, is24h });
    }

    this._updateHeader(stateObj, { hasDate, hasTime });
    if (hasTime) {
      this._updateTimeUI(is24h);
    }
    if (hasDate) {
      this._updateCalendarUI();
    }
  }

  _renderUnavailable(stateObj) {
    const statusText = !stateObj
      ? `Entity not found: ${this.config.entity}`
      : `${this.config.name || stateObj.attributes?.friendly_name || this.config.entity} (${stateObj.state})`;

    this.shadowRoot.innerHTML = `
      <style>
        ha-card {
          padding: 16px;
          display: flex;
          align-items: center;
          gap: 12px;
          color: var(--secondary-text-color, #727272);
          font-family: var(--paper-font-body1_-_font-family, inherit);
        }
        ha-icon {
          color: var(--warning-color, #ffa600);
          --mdc-icon-size: 22px;
          flex-shrink: 0;
        }
        .msg {
          font-size: 0.92rem;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
      </style>
      <ha-card>
        <ha-icon icon="mdi:alert-circle-outline"></ha-icon>
        <div class="msg" id="err-msg"></div>
      </ha-card>
    `;
    this.shadowRoot.getElementById("err-msg").textContent = statusText;
  }

  _resolveIs24h() {
    const fmt = String(this.config.time_format ?? "auto").toLowerCase();
    if (fmt === "24") return true;
    if (fmt === "12") return false;

    const haFmt = this._hass?.locale?.time_format;
    if (haFmt === "24") return true;
    if (haFmt === "12") return false;

    try {
      const lang =
        haFmt === "system" ? navigator.language : this._getLocaleLanguage();
      const resolved = new Intl.DateTimeFormat(lang, {
        hour: "numeric",
      }).resolvedOptions();
      return resolved.hour12 === false;
    } catch (_) {
      return true;
    }
  }

  _getLocaleLanguage() {
    return this._hass?.locale?.language || navigator.language || "en";
  }

  _getFirstDayOfWeek() {
    const pref = (
      this.config.first_day_of_week ||
      this._hass?.locale?.first_day_of_week ||
      "language"
    ).toLowerCase();

    if (pref === "sunday") return 0;
    if (pref === "monday") return 1;
    if (pref === "saturday") return 6;

    try {
      const loc = new Intl.Locale(this._getLocaleLanguage());
      const info =
        typeof loc.getWeekInfo === "function" ? loc.getWeekInfo() : loc.weekInfo;
      if (info && typeof info.firstDay === "number") {
        return info.firstDay % 7;
      }
    } catch (_) {}
    return 1;
  }

  _syncStateValues(stateObj) {
    const attr = stateObj.attributes || {};
    const now = new Date();

    if (attr.has_time) {
      if (Number.isInteger(attr.hour) && Number.isInteger(attr.minute)) {
        this._hour = attr.hour;
        this._minute = attr.minute;
      } else {
        const match = String(stateObj.state).match(/(\d{1,2}):(\d{2})/);
        this._hour = match ? Number(match[1]) : now.getHours();
        this._minute = match ? Number(match[2]) : now.getMinutes();
      }
    }

    if (attr.has_date) {
      if (
        Number.isInteger(attr.year) &&
        Number.isInteger(attr.month) &&
        Number.isInteger(attr.day)
      ) {
        this._year = attr.year;
        this._month = attr.month;
        this._day = attr.day;
      } else {
        const match = String(stateObj.state).match(/(\d{4})-(\d{2})-(\d{2})/);
        this._year = match ? Number(match[1]) : now.getFullYear();
        this._month = match ? Number(match[2]) : now.getMonth() + 1;
        this._day = match ? Number(match[3]) : now.getDate();
      }
    }
  }

  _buildCardDOM(stateObj, { hasDate, hasTime, is24h }) {
    this.shadowRoot.innerHTML = `
      <style>
        :host {
          display: block;
        }
        ha-card {
          padding: 16px;
          display: flex;
          flex-direction: column;
          gap: 14px;
          user-select: none;
          -webkit-user-select: none;
          font-family: var(--paper-font-body1_-_font-family, inherit);
          color: var(--primary-text-color, #212121);
          box-sizing: border-box;
        }
        .header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
        }
        .title-wrap {
          display: flex;
          align-items: center;
          gap: 10px;
          min-width: 0;
        }
        .title-wrap ha-icon {
          color: var(--state-icon-color, var(--secondary-text-color, #727272));
          --mdc-icon-size: 22px;
          flex-shrink: 0;
        }
        .title {
          font-size: 1rem;
          font-weight: 500;
          color: var(--primary-text-color, #212121);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .date-chip {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 6px 11px;
          border-radius: 999px;
          border: 1px solid var(--divider-color, rgba(127, 127, 127, 0.25));
          background: var(--secondary-background-color, rgba(127, 127, 127, 0.1));
          color: var(--primary-text-color, #212121);
          font-family: inherit;
          font-size: 0.85rem;
          font-weight: 500;
          cursor: pointer;
          flex-shrink: 0;
          transition: background 0.15s, border-color 0.15s, color 0.15s;
        }
        .date-chip ha-icon {
          --mdc-icon-size: 16px;
          color: var(--primary-color, #03a9f4);
        }
        .date-chip.open {
          border-color: var(--primary-color, #03a9f4);
          background: rgba(127, 127, 127, 0.16);
          background: color-mix(in srgb, var(--primary-color, #03a9f4) 15%, transparent);
          color: var(--primary-color, #03a9f4);
        }
        .date-chip:focus-visible {
          outline: 2px solid var(--primary-color, #03a9f4);
          outline-offset: 2px;
        }
        .calendar-drawer {
          display: none;
          flex-direction: column;
          gap: 8px;
          padding: 12px;
          border-radius: 12px;
          background: var(--secondary-background-color, rgba(127, 127, 127, 0.08));
          border: 1px solid var(--divider-color, rgba(127, 127, 127, 0.18));
        }
        .calendar-drawer.open {
          display: flex;
        }
        .cal-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
        }
        .cal-month-label {
          font-size: 0.92rem;
          font-weight: 600;
          color: var(--primary-text-color, #212121);
          text-transform: capitalize;
        }
        .cal-actions {
          display: flex;
          align-items: center;
          gap: 4px;
        }
        .cal-btn {
          border: none;
          background: transparent;
          color: var(--primary-text-color, #212121);
          border-radius: 8px;
          padding: 4px 8px;
          font-family: inherit;
          font-size: 0.78rem;
          font-weight: 500;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
        }
        .cal-btn:hover {
          background: rgba(127, 127, 127, 0.14);
        }
        .cal-btn.today-btn {
          color: var(--primary-color, #03a9f4);
          font-weight: 600;
        }
        .cal-weekdays,
        .cal-grid {
          display: grid;
          grid-template-columns: repeat(7, 1fr);
          gap: 2px;
          text-align: center;
        }
        .cal-weekday {
          font-size: 0.72rem;
          font-weight: 600;
          color: var(--secondary-text-color, #727272);
          padding: 4px 0;
        }
        .cal-day {
          aspect-ratio: 1 / 1;
          max-height: 34px;
          width: 100%;
          border: none;
          border-radius: 8px;
          background: transparent;
          color: var(--primary-text-color, #212121);
          font-family: inherit;
          font-size: 0.84rem;
          font-variant-numeric: tabular-nums;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          margin: 0 auto;
        }
        .cal-day:hover:not(.empty):not(.selected) {
          background: rgba(127, 127, 127, 0.14);
        }
        .cal-day.empty {
          pointer-events: none;
        }
        .cal-day.today:not(.selected) {
          box-shadow: inset 0 0 0 1.5px var(--primary-color, #03a9f4);
          color: var(--primary-color, #03a9f4);
          font-weight: 600;
        }
        .cal-day.selected {
          background: var(--primary-color, #03a9f4);
          color: var(--text-primary-color, #ffffff);
          font-weight: 600;
        }
        .readout-row {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 10px;
        }
        .digits-group {
          display: flex;
          align-items: center;
          gap: 4px;
        }
        .digit-pill {
          border: none;
          border-radius: 12px;
          padding: 6px 14px;
          min-width: 66px;
          font-family: inherit;
          font-size: 2.2rem;
          line-height: 1.15;
          font-weight: 600;
          font-variant-numeric: tabular-nums;
          background: var(--secondary-background-color, rgba(127, 127, 127, 0.1));
          color: var(--primary-text-color, #212121);
          cursor: pointer;
          transition: background 0.15s, color 0.15s;
        }
        .digit-pill.active {
          background: rgba(127, 127, 127, 0.18);
          background: color-mix(in srgb, var(--primary-color, #03a9f4) 16%, transparent);
          color: var(--primary-color, #03a9f4);
        }
        .digit-pill:focus-visible {
          outline: 2px solid var(--primary-color, #03a9f4);
          outline-offset: 2px;
        }
        .colon {
          font-size: 2rem;
          font-weight: 600;
          color: var(--secondary-text-color, #727272);
          padding-bottom: 3px;
        }
        .ampm-toggle {
          display: flex;
          flex-direction: column;
          border-radius: 10px;
          overflow: hidden;
          border: 1px solid var(--divider-color, rgba(127, 127, 127, 0.28));
        }
        .ampm-btn {
          border: none;
          padding: 5px 10px;
          font-family: inherit;
          font-size: 0.76rem;
          font-weight: 600;
          letter-spacing: 0.03em;
          background: transparent;
          color: var(--secondary-text-color, #727272);
          cursor: pointer;
          transition: background 0.15s, color 0.15s;
        }
        .ampm-btn + .ampm-btn {
          border-top: 1px solid var(--divider-color, rgba(127, 127, 127, 0.28));
        }
        .ampm-btn.active {
          background: var(--primary-color, #03a9f4);
          color: var(--text-primary-color, #ffffff);
        }
        .dial-wrap {
          display: flex;
          justify-content: center;
          padding: 2px 0 4px;
        }
        .dial {
          position: relative;
          width: 100%;
          max-width: ${DIAL_SIZE}px;
          aspect-ratio: 1 / 1;
          border-radius: 50%;
          background: var(--secondary-background-color, rgba(127, 127, 127, 0.1));
          touch-action: none;
          cursor: pointer;
        }
        .dial svg {
          position: absolute;
          inset: 0;
          width: 100%;
          height: 100%;
          pointer-events: none;
          overflow: visible;
        }
        .hand-line {
          stroke: var(--primary-color, #03a9f4);
          stroke-width: 2.2;
          stroke-linecap: round;
        }
        .center-pin {
          fill: var(--primary-color, #03a9f4);
        }
        .hand-thumb {
          fill: var(--primary-color, #03a9f4);
        }
        .hand-subdot {
          fill: var(--text-primary-color, #ffffff);
        }
        .dial-labels {
          position: absolute;
          inset: 0;
          pointer-events: none;
        }
        .dial-num {
          position: absolute;
          transform: translate(-50%, -50%);
          width: 32px;
          height: 32px;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          font-variant-numeric: tabular-nums;
          font-size: 0.92rem;
          font-weight: 500;
          color: var(--primary-text-color, #212121);
          transition: color 0.12s;
        }
        .dial-num.inner {
          font-size: 0.78rem;
          color: var(--secondary-text-color, #727272);
        }
        .dial-num.selected {
          color: var(--text-primary-color, #ffffff);
          font-weight: 600;
        }
      </style>

      <ha-card>
        <div class="header">
          <div class="title-wrap">
            <ha-icon id="card-icon"></ha-icon>
            <div class="title" id="card-title"></div>
          </div>
          ${
            hasDate && hasTime
              ? `<button type="button" class="date-chip" id="date-chip" aria-expanded="false">
                   <ha-icon icon="mdi:calendar-month-outline"></ha-icon>
                   <span id="date-chip-text"></span>
                 </button>`
              : ""
          }
        </div>

        ${
          hasDate
            ? `<div class="calendar-drawer" id="calendar-drawer">
                 <div class="cal-header">
                   <div class="cal-month-label" id="cal-month-label"></div>
                   <div class="cal-actions">
                     <button type="button" class="cal-btn today-btn" id="cal-today">Today</button>
                     <button type="button" class="cal-btn" id="cal-prev" aria-label="Previous month">&#9664;</button>
                     <button type="button" class="cal-btn" id="cal-next" aria-label="Next month">&#9654;</button>
                   </div>
                 </div>
                 <div class="cal-weekdays" id="cal-weekdays"></div>
                 <div class="cal-grid" id="cal-grid"></div>
               </div>`
            : ""
        }

        ${
          hasTime
            ? `<div class="readout-row">
                 <div class="digits-group">
                   <button type="button" class="digit-pill" id="hour-btn" aria-label="Hours"></button>
                   <span class="colon">:</span>
                   <button type="button" class="digit-pill" id="min-btn" aria-label="Minutes"></button>
                 </div>
                 ${
                   !is24h
                     ? `<div class="ampm-toggle">
                          <button type="button" class="ampm-btn" id="am-btn">AM</button>
                          <button type="button" class="ampm-btn" id="pm-btn">PM</button>
                        </div>`
                     : ""
                 }
               </div>

               <div class="dial-wrap">
                 <div class="dial" id="dial">
                   <svg viewBox="0 0 ${DIAL_SIZE} ${DIAL_SIZE}">
                     <line class="hand-line" id="hand-line" x1="${CENTER}" y1="${CENTER}" x2="${CENTER}" y2="${CENTER - R_OUTER}"></line>
                     <circle class="center-pin" cx="${CENTER}" cy="${CENTER}" r="3.5"></circle>
                     <circle class="hand-thumb" id="hand-thumb" cx="${CENTER}" cy="${CENTER - R_OUTER}" r="16"></circle>
                     <circle class="hand-subdot" id="hand-subdot" cx="${CENTER}" cy="${CENTER - R_OUTER}" r="2.5" style="display:none"></circle>
                   </svg>
                   <div class="dial-labels" id="dial-labels"></div>
                 </div>
               </div>`
            : ""
        }
      </ha-card>
    `;

    this._bindEvents({ hasDate, hasTime, is24h });
  }

  _bindEvents({ hasDate, hasTime, is24h }) {
    const root = this.shadowRoot;

    if (hasDate && hasTime) {
      const chip = root.getElementById("date-chip");
      chip.addEventListener("click", () => {
        this._calendarOpen = !this._calendarOpen;
        if (this._calendarOpen) {
          this._viewYear = this._year;
          this._viewMonth = this._month;
        }
        this._updateHeader(this._hass.states[this.config.entity], {
          hasDate,
          hasTime,
        });
        this._updateCalendarUI();
      });
    }

    if (hasDate) {
      this._renderWeekdayHeaders();
      root.getElementById("cal-prev").addEventListener("click", () => {
        this._viewMonth -= 1;
        if (this._viewMonth < 1) {
          this._viewMonth = 12;
          this._viewYear -= 1;
        }
        this._updateCalendarUI();
      });
      root.getElementById("cal-next").addEventListener("click", () => {
        this._viewMonth += 1;
        if (this._viewMonth > 12) {
          this._viewMonth = 1;
          this._viewYear += 1;
        }
        this._updateCalendarUI();
      });
      root.getElementById("cal-today").addEventListener("click", () => {
        const today = new Date();
        this._year = today.getFullYear();
        this._month = today.getMonth() + 1;
        this._day = today.getDate();
        this._viewYear = this._year;
        this._viewMonth = this._month;
        this._onChange();
        this._updateHeader(this._hass.states[this.config.entity], {
          hasDate,
          hasTime,
        });
        this._updateCalendarUI();
      });
    }

    if (hasTime) {
      const hourBtn = root.getElementById("hour-btn");
      const minBtn = root.getElementById("min-btn");

      hourBtn.addEventListener("click", () => {
        this._mode = "hour";
        this._updateTimeUI(is24h);
      });
      minBtn.addEventListener("click", () => {
        this._mode = "minute";
        this._updateTimeUI(is24h);
      });

      hourBtn.addEventListener("keydown", (e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const delta = e.key === "ArrowUp" ? 1 : -1;
          this._hour = (this._hour + delta + 24) % 24;
          this._mode = "hour";
          this._updateTimeUI(is24h);
          this._onChange();
        }
      });
      minBtn.addEventListener("keydown", (e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const step = this.config.minute_step || 1;
          const delta = e.key === "ArrowUp" ? step : -step;
          this._minute = (this._minute + delta + 60) % 60;
          this._mode = "minute";
          this._updateTimeUI(is24h);
          this._onChange();
        }
      });

      if (!is24h) {
        root.getElementById("am-btn").addEventListener("click", () => {
          if (this._hour >= 12) {
            this._hour -= 12;
            this._updateTimeUI(false);
            this._onChange();
          }
        });
        root.getElementById("pm-btn").addEventListener("click", () => {
          if (this._hour < 12) {
            this._hour += 12;
            this._updateTimeUI(false);
            this._onChange();
          }
        });
      }

      const dial = root.getElementById("dial");
      dial.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        e.preventDefault();
        this._isDragging = true;
        try {
          dial.setPointerCapture(e.pointerId);
        } catch (_) {}
        this._handleDialPointer(e, dial, is24h);
      });

      dial.addEventListener("pointermove", (e) => {
        if (!this._isDragging) return;
        e.preventDefault();
        this._handleDialPointer(e, dial, is24h);
      });

      const finishDrag = (e, cancelled) => {
        if (!this._isDragging) return;
        this._isDragging = false;
        try {
          if (dial.hasPointerCapture(e.pointerId)) {
            dial.releasePointerCapture(e.pointerId);
          }
        } catch (_) {}

        this._onChange();

        if (
          !cancelled &&
          this._mode === "hour" &&
          this.config.auto_advance !== false
        ) {
          this._mode = "minute";
        }
        this._updateTimeUI(is24h);
      };

      dial.addEventListener("pointerup", (e) => finishDrag(e, false));
      dial.addEventListener("pointercancel", (e) => finishDrag(e, true));
    }
  }

  _handleDialPointer(e, dialEl, is24h) {
    const rect = dialEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const px = ((e.clientX - rect.left) / rect.width) * DIAL_SIZE;
    const py = ((e.clientY - rect.top) / rect.height) * DIAL_SIZE;
    const dx = px - CENTER;
    const dy = py - CENTER;
    const dist = Math.hypot(dx, dy);

    if (dist < CENTER_DEADZONE) return;

    const angleDeg = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;

    if (this._mode === "hour") {
      const sector = Math.round(angleDeg / 30) % 12;
      if (is24h) {
        const isInner = dist < RING_THRESHOLD;
        if (isInner) {
          this._hour = sector === 0 ? 0 : sector + 12;
        } else {
          this._hour = sector === 0 ? 12 : sector;
        }
      } else {
        const isPm = this._hour >= 12;
        const h12 = sector === 0 ? 12 : sector;
        this._hour = isPm ? (h12 === 12 ? 12 : h12 + 12) : h12 === 12 ? 0 : h12;
      }
    } else {
      const step = this.config.minute_step || 1;
      const rawMin = angleDeg / 6;
      this._minute = (Math.round(rawMin / step) * step) % 60;
    }

    this._updateTimeUI(is24h);
  }

  _updateHeader(stateObj, { hasDate, hasTime }) {
    const root = this.shadowRoot;
    const titleEl = root.getElementById("card-title");
    const iconEl = root.getElementById("card-icon");
    if (!titleEl || !iconEl) return;

    const attr = stateObj.attributes || {};
    titleEl.textContent =
      this.config.name || attr.friendly_name || this.config.entity;

    const fallbackIcon =
      hasDate && hasTime
        ? "mdi:calendar-clock"
        : hasDate
        ? "mdi:calendar"
        : "mdi:clock-outline";
    iconEl.setAttribute("icon", this.config.icon || attr.icon || fallbackIcon);

    if (hasDate && hasTime) {
      const chip = root.getElementById("date-chip");
      const chipText = root.getElementById("date-chip-text");
      if (chip && chipText) {
        const localDate = new Date(this._year, this._month - 1, this._day);
        chipText.textContent = new Intl.DateTimeFormat(
          this._getLocaleLanguage(),
          {
            weekday: "short",
            day: "numeric",
            month: "short",
          }
        ).format(localDate);
        chip.classList.toggle("open", this._calendarOpen);
        chip.setAttribute("aria-expanded", String(this._calendarOpen));
      }
    }
  }

  _updateTimeUI(is24h) {
    const root = this.shadowRoot;
    const hourBtn = root.getElementById("hour-btn");
    const minBtn = root.getElementById("min-btn");
    if (!hourBtn || !minBtn) return;

    const displayHour = is24h
      ? String(this._hour).padStart(2, "0")
      : String(this._hour % 12 === 0 ? 12 : this._hour % 12).padStart(2, "0");

    hourBtn.textContent = displayHour;
    minBtn.textContent = String(this._minute).padStart(2, "0");

    hourBtn.classList.toggle("active", this._mode === "hour");
    minBtn.classList.toggle("active", this._mode === "minute");

    if (!is24h) {
      const isPm = this._hour >= 12;
      root.getElementById("am-btn")?.classList.toggle("active", !isPm);
      root.getElementById("pm-btn")?.classList.toggle("active", isPm);
    }

    let angleDeg = 0;
    let handRadius = R_OUTER;
    let thumbRadius = 16;
    let showSubdot = false;

    if (this._mode === "hour") {
      if (is24h) {
        const isInner = this._hour === 0 || this._hour >= 13;
        const sector = this._hour % 12;
        angleDeg = sector * 30;
        handRadius = isInner ? R_INNER : R_OUTER;
        thumbRadius = isInner ? 14 : 16;
      } else {
        angleDeg = (this._hour % 12) * 30;
        handRadius = R_OUTER;
      }
    } else {
      angleDeg = this._minute * 6;
      handRadius = R_OUTER;
      showSubdot = this._minute % 5 !== 0;
    }

    const rad = (angleDeg * Math.PI) / 180;
    const tx = CENTER + handRadius * Math.sin(rad);
    const ty = CENTER - handRadius * Math.cos(rad);

    const line = root.getElementById("hand-line");
    const thumb = root.getElementById("hand-thumb");
    const subdot = root.getElementById("hand-subdot");

    line.setAttribute("x2", tx.toFixed(2));
    line.setAttribute("y2", ty.toFixed(2));
    thumb.setAttribute("cx", tx.toFixed(2));
    thumb.setAttribute("cy", ty.toFixed(2));
    thumb.setAttribute("r", String(thumbRadius));

    if (showSubdot) {
      subdot.style.display = "block";
      subdot.setAttribute("cx", tx.toFixed(2));
      subdot.setAttribute("cy", ty.toFixed(2));
    } else {
      subdot.style.display = "none";
    }

    this._renderDialLabels(is24h);
  }

  _renderDialLabels(is24h) {
    const container = this.shadowRoot.getElementById("dial-labels");
    if (!container) return;

    const labelsKey = `${this._mode}|${is24h}`;
    if (this._renderedLabelsKey !== labelsKey) {
      this._renderedLabelsKey = labelsKey;
      container.innerHTML = "";

      if (this._mode === "hour") {
        for (let s = 0; s < 12; s++) {
          const val = s === 0 ? 12 : s;
          this._appendDialLabel(container, {
            sectorAngle: s * 30,
            radius: R_OUTER,
            text: String(val),
            dataVal: val,
            isInner: false,
          });
        }
        if (is24h) {
          for (let s = 0; s < 12; s++) {
            const val = s === 0 ? 0 : s + 12;
            this._appendDialLabel(container, {
              sectorAngle: s * 30,
              radius: R_INNER,
              text: val === 0 ? "00" : String(val),
              dataVal: val,
              isInner: true,
            });
          }
        }
      } else {
        for (let m = 0; m < 60; m += 5) {
          this._appendDialLabel(container, {
            sectorAngle: m * 6,
            radius: R_OUTER,
            text: String(m).padStart(2, "0"),
            dataVal: m,
            isInner: false,
          });
        }
      }
    }

    const activeVal =
      this._mode === "hour"
        ? is24h
          ? this._hour
          : this._hour % 12 === 0
          ? 12
          : this._hour % 12
        : this._minute;

    container.querySelectorAll(".dial-num").forEach((el) => {
      const match = Number(el.dataset.val) === activeVal;
      el.classList.toggle("selected", match);
    });
  }

  _appendDialLabel(container, { sectorAngle, radius, text, dataVal, isInner }) {
    const rad = (sectorAngle * Math.PI) / 180;
    const xPct = ((CENTER + radius * Math.sin(rad)) / DIAL_SIZE) * 100;
    const yPct = ((CENTER - radius * Math.cos(rad)) / DIAL_SIZE) * 100;

    const el = document.createElement("div");
    el.className = `dial-num${isInner ? " inner" : ""}`;
    el.style.left = `${xPct.toFixed(3)}%`;
    el.style.top = `${yPct.toFixed(3)}%`;
    el.dataset.val = String(dataVal);
    el.textContent = text;
    container.appendChild(el);
  }

  _renderWeekdayHeaders() {
    const container = this.shadowRoot.getElementById("cal-weekdays");
    if (!container) return;
    container.innerHTML = "";

    const firstDow = this._getFirstDayOfWeek();
    const fmt = new Intl.DateTimeFormat(this._getLocaleLanguage(), {
      weekday: "narrow",
    });

    for (let i = 0; i < 7; i++) {
      const dow = (firstDow + i) % 7;
      const refDate = new Date(2026, 0, 4 + dow);
      const cell = document.createElement("div");
      cell.className = "cal-weekday";
      cell.textContent = fmt.format(refDate);
      container.appendChild(cell);
    }
  }

  _updateCalendarUI() {
    const drawer = this.shadowRoot.getElementById("calendar-drawer");
    if (!drawer) return;

    drawer.classList.toggle("open", this._calendarOpen);
    if (!this._calendarOpen) return;

    const monthLabel = this.shadowRoot.getElementById("cal-month-label");
    const grid = this.shadowRoot.getElementById("cal-grid");

    const viewDate = new Date(this._viewYear, this._viewMonth - 1, 1);
    monthLabel.textContent = new Intl.DateTimeFormat(
      this._getLocaleLanguage(),
      {
        month: "long",
        year: "numeric",
      }
    ).format(viewDate);

    grid.innerHTML = "";

    const firstDow = this._getFirstDayOfWeek();
    const startWeekday = viewDate.getDay();
    const leadingBlanks = (startWeekday - firstDow + 7) % 7;
    const daysInMonth = new Date(this._viewYear, this._viewMonth, 0).getDate();

    const today = new Date();
    const tY = today.getFullYear();
    const tM = today.getMonth() + 1;
    const tD = today.getDate();

    for (let b = 0; b < leadingBlanks; b++) {
      const empty = document.createElement("div");
      empty.className = "cal-day empty";
      grid.appendChild(empty);
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cal-day";
      btn.textContent = String(d);

      const isToday =
        this._viewYear === tY && this._viewMonth === tM && d === tD;
      const isSelected =
        this._viewYear === this._year &&
        this._viewMonth === this._month &&
        d === this._day;

      if (isToday) btn.classList.add("today");
      if (isSelected) btn.classList.add("selected");

      btn.addEventListener("click", () => {
        this._year = this._viewYear;
        this._month = this._viewMonth;
        this._day = d;
        this._onChange();

        const stateObj = this._hass?.states?.[this.config.entity];
        if (stateObj) {
          this._updateHeader(stateObj, {
            hasDate: Boolean(stateObj.attributes.has_date),
            hasTime: Boolean(stateObj.attributes.has_time),
          });
        }
        this._updateCalendarUI();
      });

      grid.appendChild(btn);
    }
  }

  _onChange() {
    if (!this._inDialog) this._commitToHass();
  }

  _commitToHass() {
    if (!this._hass || !this.config?.entity) return;
    const stateObj = this._hass.states[this.config.entity];
    if (!stateObj) return;

    const { has_date, has_time } = stateObj.attributes;
    const serviceData = { entity_id: this.config.entity };

    if (has_date) {
      const yyyy = String(this._year).padStart(4, "0");
      const mm = String(this._month).padStart(2, "0");
      const dd = String(this._day).padStart(2, "0");
      serviceData.date = `${yyyy}-${mm}-${dd}`;
    }

    if (has_time) {
      const hh = String(this._hour).padStart(2, "0");
      const min = String(this._minute).padStart(2, "0");
      serviceData.time = `${hh}:${min}:00`;
    }

    this._holdSyncUntil = Date.now() + 700;
    return this._hass.callService("input_datetime", "set_datetime", serviceData);
  }

  getCardSize() {
    return 6;
  }

  getGridOptions() {
    return {
      columns: 6,
      min_columns: 6,
    };
  }
}

// Home Assistant dispatches ll-custom for dashboard actions using fire-dom-event.
function openDatetimePicker(event) {
  const config = event.detail?.bread_datetime;
  if (!config || document.getElementById("bread-datetime-dialog")) return;

  const hass = document.querySelector("home-assistant")?.hass ??
    event.composedPath().find((node) => node.hass?.states)?.hass;
  if (!hass) return;

  const dialog = document.createElement("dialog");
  dialog.id = "bread-datetime-dialog";
  dialog.innerHTML = `
    <style>
      #bread-datetime-dialog {
        box-sizing: border-box;
        width: min(380px, calc(100vw - 24px));
        max-height: calc(100vh - 32px);
        max-height: calc(100dvh - 32px);
        margin: auto;
        padding: 0;
        border: 0;
        border-radius: var(--ha-card-border-radius, 16px);
        background: var(--card-background-color, #fff);
        color: var(--primary-text-color, #212121);
        font: inherit;
        overscroll-behavior: contain;
        --ha-card-border-width: 0;
        --ha-card-box-shadow: none;
      }
      #bread-datetime-dialog::backdrop { background: rgba(0, 0, 0, 0.48); }
      #bread-datetime-dialog footer {
        position: sticky;
        bottom: 0;
        z-index: 1;
        text-align: right;
        padding: 8px 12px;
        background: inherit;
      }
      #bread-datetime-dialog button {
        font: inherit;
        font-weight: 500;
        border: 0;
        border-radius: 22px;
        padding: 0 20px;
        min-height: 44px;
        cursor: pointer;
        color: var(--primary-color, #0277bd);
        background: transparent;
      }
      #bread-datetime-dialog .save {
        background: var(--primary-color, #0277bd);
        color: var(--text-primary-color, white);
      }
      #bread-datetime-dialog button:disabled { opacity: 0.6; cursor: default; }
      #bread-datetime-dialog [role="alert"] {
        color: var(--error-color, #b3261e);
        text-align: left;
        overflow-wrap: anywhere;
      }
    </style>
    <bread-datetime-card></bread-datetime-card>
    <footer>
      <div role="alert"></div>
      <button type="button" class="cancel">Cancel</button>
      <button type="button" class="save">Save</button>
    </footer>
  `;

  const picker = dialog.querySelector("bread-datetime-card");
  const cancel = dialog.querySelector(".cancel");
  const save = dialog.querySelector(".save");
  const error = dialog.querySelector('[role="alert"]');
  const state = hass.states[config.entity];
  dialog.setAttribute(
    "aria-label",
    config.name || state?.attributes?.friendly_name || "Set date and time"
  );

  // Only the dialog owns this instance. Keep edits local until Save.
  picker._inDialog = true;
  if (
    typeof config.entity === "string" &&
    config.entity.startsWith("input_datetime.")
  ) {
    picker.setConfig(config);
    picker.hass = hass;
    save.disabled = !state || ["unknown", "unavailable"].includes(state.state);
  } else {
    error.textContent = "Choose an input_datetime entity for bread_datetime.";
    save.disabled = true;
  }

  cancel.onclick = () => dialog.close();
  dialog.oncancel = (e) => {
    if (cancel.disabled) e.preventDefault();
  };
  dialog.onclose = () => dialog.remove();
  save.onclick = async () => {
    if (save.disabled) return;
    save.disabled = cancel.disabled = picker.inert = true;
    save.textContent = "Saving…";
    error.textContent = "";
    try {
      await picker._commitToHass();
      dialog.close();
    } catch (err) {
      error.textContent = err?.message || "Could not save. Please try again.";
      save.disabled = cancel.disabled = picker.inert = false;
      save.textContent = "Save";
    }
  };

  document.body.appendChild(dialog);
  dialog.showModal();
}

if (!customElements.get("bread-datetime-card")) {
  customElements.define("bread-datetime-card", BreadDatetimeCard);
  window.addEventListener("ll-custom", openDatetimePicker);
}

window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === "bread-datetime-card")) {
  window.customCards.push({
    type: "bread-datetime-card",
    name: "Bread Datetime Card",
    description:
      "Touch-friendly 12h/24h analog clock dial and inline calendar for input_datetime helpers.",
    preview: true,
  });
}
