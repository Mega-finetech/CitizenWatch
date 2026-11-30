const app = {
    authMode: 'signin',
    currentUser: null,
    isGuest: false,
    incidents: [],
    myIncidents: [],
    selectedCategory: 'All',
    currentLat: null,
    currentLng: null,
    currentPhotoBase64: '',
    unsubscribeIncidents: null,
    _initialized: false,
    _authBusy: false,
    _submitting: false,
    _toastTimer: null,

    IMAGE_FALLBACK: 'https://placehold.co/600x400/161F30/94A3B8?text=Incident+Report',

    escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    },

    incidentImage(inc) {
        const raw = String((inc && (inc.imageUrl || inc.image || inc.photoUrl)) || '').trim();
        if (/^(data:image\/[a-z0-9.+-]+;base64,|https?:\/\/|blob:)/i.test(raw)) {
            return raw;
        }
        return this.IMAGE_FALLBACK;
    },

    imageOnErrorAttr() {
        return `onerror="this.onerror=null;this.src='${this.IMAGE_FALLBACK}'"`;
    },

    formatDate(value) {
        if (!value) return 'Just now';
        const date = value instanceof Date ? value : new Date(value);
        return isNaN(date.getTime()) ? '' : date.toLocaleString();
    },

    formatCoord(value) {
        const number = Number(value);
        return Number.isFinite(number) ? number.toFixed(4) : '0.0000';
    },

    getSettings() {
        let saved = {};
        try {
            saved = JSON.parse(localStorage.getItem('cw_settings') || '{}') || {};
        } catch (_) {
            saved = {};
        }
        return Object.assign({ alerts: true, gps: true }, saved);
    },

    guestUser() {
        return { uid: 'guest', name: 'Guest', email: '' };
    },

    purgeLegacyStorage() {
        // Remove legacy incident caches. Preserve cw_user/cw_accounts for profile avatar cache,
        // but never keep plaintext passwords in them.
        ['cw_local_incidents', 'cw_deleted_incidents', 'cw_seed_incidents']
            .forEach(key => localStorage.removeItem(key));

        try {
            const user = JSON.parse(localStorage.getItem('cw_user') || 'null');
            if (user && typeof user === 'object') {
                delete user.password;
                delete user.appPassword;
                localStorage.setItem('cw_user', JSON.stringify({
                    uid: user.uid || '',
                    name: user.name || '',
                    email: user.email || '',
                    avatarUrl: user.avatarUrl || ''
                }));
            }
        } catch (_) {
            localStorage.removeItem('cw_user');
        }

        try {
            const accounts = JSON.parse(localStorage.getItem('cw_accounts') || 'null');
            if (Array.isArray(accounts)) {
                const sanitized = accounts.map(account => {
                    if (!account || typeof account !== 'object') return null;
                    const clean = Object.assign({}, account);
                    delete clean.password;
                    delete clean.appPassword;
                    return clean;
                }).filter(Boolean);
                localStorage.setItem('cw_accounts', JSON.stringify(sanitized));
            }
        } catch (_) {
            localStorage.removeItem('cw_accounts');
        }
    },

    init() {
        if (this._initialized) return;
        this._initialized = true;

        this.purgeLegacyStorage();
        this.isGuest = sessionStorage.getItem('cw_guest') === '1';

        if (typeof cwApi === 'undefined' || !cwApi.onAuthChange) {
            this.showAuthError('Firebase failed to load. Please restart the app.');
            return;
        }

        cwApi.onAuthChange(user => {
            if (user) {
                const sameUser = this.currentUser && this.currentUser.uid === user.uid;
                const avatarUrl = this.getStoredAvatar(user.uid, user.email) ||
                    (sameUser && this.currentUser && this.currentUser.avatarUrl) || '';
                this.isGuest = false;
                sessionStorage.removeItem('cw_guest');
                this.currentUser = Object.assign({}, user, { avatarUrl });
                if (!sameUser) this.enterApp();
            } else if (this.isGuest) {
                const sameGuest = this.currentUser && this.currentUser.uid === 'guest';
                this.currentUser = this.guestUser();
                if (!sameGuest) this.enterApp();
            } else {
                this.currentUser = null;
                this.stopIncidentFeed();
                this.switchScreen('screen-auth');
            }
        });
    },

    /* ---------------- AUTHENTICATION ---------------- */
    showAuthError(message) {
        const errorEl = document.getElementById('auth-error');
        if (!errorEl) return;
        errorEl.textContent = String(message || '');
        errorEl.classList.toggle('hidden', !message);
    },

    switchAuthTab(mode) {
        this.authMode = mode;
        document.getElementById('tab-signin').classList.toggle('active', mode === 'signin');
        document.getElementById('tab-signup').classList.toggle('active', mode === 'signup');
        document.getElementById('signup-name-group').classList.toggle('hidden', mode === 'signin');
        document.getElementById('auth-submit-btn').textContent = mode === 'signin' ? 'Sign In' : 'Create Account';
        this.showAuthError('');

        const fullName = document.getElementById('auth-fullname');
        if (fullName) fullName.required = mode === 'signup';

        const userInput = document.getElementById('auth-username');
        if (userInput) {
            userInput.type = 'email';
            userInput.placeholder = 'Email Address';
        }
    },

    togglePasswordVisibility() {
        const pwInput = document.getElementById('auth-password');
        pwInput.type = pwInput.type === 'password' ? 'text' : 'password';
    },

    async handleAuthSubmit(e) {
        e.preventDefault();
        if (this._authBusy) return;

        const email = document.getElementById('auth-username').value.trim();
        const password = document.getElementById('auth-password').value;
        const fullName = document.getElementById('auth-fullname').value.trim();
        const btn = document.getElementById('auth-submit-btn');

        this.showAuthError('');

        if (!email) {
            this.showAuthError('Please enter your email address.');
            return;
        }
        if (!password) {
            this.showAuthError('Please enter your password.');
            return;
        }
        if (this.authMode === 'signup') {
            if (!fullName) {
                this.showAuthError('Please enter your full name.');
                return;
            }
            if (password.length < 6) {
                this.showAuthError('Password must be at least 6 characters.');
                return;
            }
        }

        this._authBusy = true;
        btn.disabled = true;
        btn.textContent = this.authMode === 'signin' ? 'Signing in...' : 'Creating account...';

        try {
            const user = this.authMode === 'signup'
                ? await cwApi.signUp(fullName, email, password)
                : await cwApi.signIn(email, password);

            this.isGuest = false;
            sessionStorage.removeItem('cw_guest');
            this.currentUser = user;
            document.getElementById('auth-password').value = '';
            this.enterApp();
        } catch (err) {
            this.showAuthError(cwApi.mapError(err));
        } finally {
            this._authBusy = false;
            btn.disabled = false;
            btn.textContent = this.authMode === 'signin' ? 'Sign In' : 'Create Account';
        }
    },

    async handleForgotPassword() {
        const email = document.getElementById('auth-username').value.trim();
        this.showAuthError('');

        if (!email) {
            this.showAuthError('Enter your email address above first, then tap "Forgot Password?".');
            document.getElementById('auth-username').focus();
            return;
        }

        try {
            await cwApi.resetPassword(email);
            alert(`Password reset email sent to ${email}. Check your inbox (and spam folder).`);
        } catch (err) {
            this.showAuthError(cwApi.mapError(err));
        }
    },

    continueAsGuest() {
        this.isGuest = true;
        sessionStorage.setItem('cw_guest', '1');
        this.currentUser = this.guestUser();
        this.enterApp();
    },

    async logout() {
        this.isGuest = false;
        sessionStorage.removeItem('cw_guest');
        this.stopIncidentFeed();
        this.currentUser = null;
        this.myIncidents = [];

        try {
            await cwApi.signOut();
        } catch (err) {
            this.showAuthError(cwApi.mapError(err));
        }

        this.switchScreen('screen-auth');
        document.getElementById('auth-password').value = '';
    },

    requireAuth(message) {
        if (this.currentUser && this.currentUser.uid && this.currentUser.uid !== 'guest') {
            return true;
        }
        this.showAuthScreen(message || 'Please sign in to report an incident');
        return false;
    },

    showAuthScreen(message) {
        this.stopIncidentFeed();
        this.switchScreen('screen-auth');
        this.showAuthError(message || '');
    },

    enterApp() {
        this.showAuthError('');
        this.switchScreen('screen-feed');
        this.startIncidentFeed();
        this.loadIncidents(false);
    },

    startIncidentFeed() {
        if (this.unsubscribeIncidents) return;
        this.unsubscribeIncidents = cwApi.subscribeToIncidents(
            incident => this.handleIncomingIncident(incident),
            () => {}
        );
    },

    stopIncidentFeed() {
        if (typeof this.unsubscribeIncidents === 'function') {
            try {
                this.unsubscribeIncidents();
            } catch (_) {
                // Listener already detached.
            }
        }
        this.unsubscribeIncidents = null;
    },

    switchScreen(screenId) {
        document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
        document.getElementById(screenId).classList.add('active');
        window.scrollTo(0, 0);
    },

    showToast(message, isAlert) {
        const el = document.getElementById('cw-toast');
        if (!el) {
            if (isAlert) alert(message);
            return;
        }

        clearTimeout(this._toastTimer);
        el.textContent = String(message || '');
        el.classList.toggle('alert', !!isAlert);
        el.classList.remove('hidden');
        this._toastTimer = setTimeout(() => el.classList.add('hidden'), isAlert ? 5000 : 3500);
    },

    scheduleLocalNotification(incident) {
        try {
            const local = window.cordova &&
                window.cordova.plugins &&
                window.cordova.plugins.notification &&
                window.cordova.plugins.notification.local;

            if (local && typeof local.schedule === 'function') {
                local.schedule({
                    id: Math.floor(Date.now() / 1000),
                    title: `New ${incident.category} incident`,
                    text: incident.title,
                    foreground: true,
                    vibrate: true
                });
            }
        } catch (_) {
            // Local notifications are optional.
        }
    },

    /* ---------------- FEED & FILTERING ---------------- */
    async loadIncidents(isManualRefresh) {
        try {
            this.incidents = await cwApi.fetchIncidents();
            this.updateFeedIndicators();
            this.renderFeed();
            if (isManualRefresh) this.showToast('Live incidents feed refreshed.');
        } catch (err) {
            this.updateFeedIndicators();
            this.renderFeed();
            this.showToast(cwApi.mapError(err), true);
        }
    },

    updateFeedIndicators() {
        const badge = document.getElementById('notif-badge');
        const banner = document.getElementById('urgent-banner');
        const bannerText = document.getElementById('urgent-banner-text');
        if (!badge || !banner || !bannerText) return;

        const count = this.incidents.length;
        badge.textContent = String(count);
        badge.classList.toggle('hidden', count === 0);
        banner.classList.toggle('hidden', count === 0);

        if (count > 0) {
            bannerText.innerHTML =
                `<strong>New Incident Reported:</strong> ${this.escapeHtml(this.incidents[0].title)} (highly visible and urgent)`;
        } else {
            bannerText.textContent = '';
        }
    },

    handleIncomingIncident(incident) {
        const exists = this.incidents.some(item => String(item.id) === String(incident.id));
        if (!exists) {
            this.incidents.unshift(incident);
            this.incidents.sort((a, b) => {
                const aTime = a.createdAt ? a.createdAt.getTime() : 0;
                const bTime = b.createdAt ? b.createdAt.getTime() : 0;
                return bTime - aTime;
            });
            this.incidents = this.incidents.slice(0, 30);
            this.updateFeedIndicators();
            this.renderFeed();
        }

        const myUid = this.currentUser && this.currentUser.uid;
        const fromAnotherUser = !myUid || myUid === 'guest' || incident.authorUid !== myUid;

        if (fromAnotherUser && this.getSettings().alerts !== false) {
            this.showToast(`New ${incident.category} incident: ${incident.title}`, true);
            this.scheduleLocalNotification(incident);
        }
    },

    filterCategory(cat, btnEl) {
        this.selectedCategory = cat;
        document.querySelectorAll('#category-chips .chip').forEach(c => c.classList.remove('active'));
        if (btnEl) btnEl.classList.add('active');
        this.renderFeed();
    },

    renderFeed() {
        const container = document.getElementById('feed-container');
        const list = this.selectedCategory === 'All'
            ? this.incidents
            : this.incidents.filter(i => (i.category || '').toLowerCase() === this.selectedCategory.toLowerCase());

        if (list.length === 0) {
            container.innerHTML = `<p style="text-align:center;color:#94A3B8;padding:30px 0;">No ${this.escapeHtml(this.selectedCategory)} incidents reported yet.</p>`;
            return;
        }

        container.innerHTML = list.map(inc => {
            const category = inc.category || 'Incident';
            const coords = `${this.formatCoord(inc.lat)}&deg; N, ${this.formatCoord(inc.lng)}&deg; E`;
            const image = this.escapeHtml(this.incidentImage(inc));

            return `
                <article class="incident-card" data-id="${this.escapeHtml(inc.id)}" onclick="app.openDetail(this.dataset.id)">
                    <img src="${image}" alt="${this.escapeHtml(inc.title)}" class="card-left-img" ${this.imageOnErrorAttr()} />
                    <div class="card-right-body">
                        <div>
                            <div class="card-top-meta">
                                <span class="cat-tag-pill ${category === 'Fire' ? 'cat-fire' : ''}">${this.escapeHtml(category)}</span>
                                <span class="time-muted">${this.escapeHtml(this.formatDate(inc.createdAt))}</span>
                            </div>
                            <h3 class="card-title-bold">${this.escapeHtml(inc.title)}</h3>
                            <p class="active-now-sub">Active Now</p>
                            <div class="gps-gold-pill">&#128205; ${coords}</div>
                        </div>
                        <button type="button" class="btn-view-map" data-id="${this.escapeHtml(inc.id)}" onclick="event.stopPropagation(); app.openDetail(this.dataset.id)">View Map</button>
                    </div>
                </article>
            `;
        }).join('');
    },

    openFirstIncident() {
        if (this.incidents.length > 0) {
            this.openDetail(this.incidents[0].id);
        }
    },

    /* ---------------- INCIDENT DETAILS ---------------- */
    openDetail(id) {
        const inc = this.incidents.find(i => String(i.id) === String(id)) ||
            this.myIncidents.find(i => String(i.id) === String(id));
        if (!inc) return;

        const image = this.escapeHtml(this.incidentImage(inc));
        document.getElementById('detail-cat-pill').textContent = (inc.category || 'INCIDENT').toUpperCase();
        document.getElementById('detail-content').innerHTML = `
            <img src="${image}" alt="${this.escapeHtml(inc.title)}" class="detail-hero-img" ${this.imageOnErrorAttr()} />
            <div class="detail-text-wrap">
                <h1 class="detail-title-lg">${this.escapeHtml(inc.title)}</h1>
                <p class="detail-byline">Reported by: <strong>${this.escapeHtml(inc.authorName || 'Citizen Reporter')}</strong> &bull; Active Now</p>
                <p class="detail-date-sub">${this.escapeHtml(this.formatDate(inc.createdAt))}</p>
                <p class="detail-desc-p">${this.escapeHtml(inc.description)}</p>

                <div class="detail-loc-card">
                    <div class="detail-loc-top">
                        <div>
                            <p class="detail-loc-label">Incident Location</p>
                            <p class="detail-loc-coords">${this.formatCoord(inc.lat)}&deg; N, ${this.formatCoord(inc.lng)}&deg; E</p>
                        </div>
                        <div class="mini-map-box">
                            <svg width="30" height="30" viewBox="0 0 24 24" fill="#EF4444"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/></svg>
                        </div>
                    </div>
                    <button type="button" class="btn-open-gmaps" data-lat="${this.escapeHtml(inc.lat)}" data-lng="${this.escapeHtml(inc.lng)}" onclick="app.openGoogleMaps(this.dataset.lat, this.dataset.lng)">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="#06281E"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/></svg>
                        <span>Open in Google Maps</span>
                    </button>
                </div>
            </div>
        `;
        this.switchScreen('screen-detail');
    },

    openGoogleMaps(lat, lng) {
        const latNum = Number(lat);
        const lngNum = Number(lng);
        if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) {
            this.showToast('Location unavailable for this incident.', true);
            return;
        }
        const url = `https://www.google.com/maps/search/?api=1&query=${latNum},${lngNum}`;
        window.open(url, '_system');
    },

    /* ---------------- REPORT NEW INCIDENT ---------------- */
    openCreateScreen() {
        if (!this.requireAuth('Please sign in to report an incident')) return;

        this.clearPhoto();
        this.currentLat = null;
        this.currentLng = null;
        document.getElementById('create-error').classList.add('hidden');
        this.switchScreen('screen-create');
        this.captureGPS();
    },

    cancelCreate() {
        this.clearPhoto();
        this.currentLat = null;
        this.currentLng = null;
        document.getElementById('create-form').reset();
        this.selectCreateCategory('Accident', document.querySelector('#create-cat-pills .chip'));
        const gpsLabel = document.getElementById('gps-coords-text');
        if (gpsLabel) gpsLabel.textContent = 'Location unavailable';
        this.switchScreen('screen-feed');
    },

    selectCreateCategory(cat, btnEl) {
        document.getElementById('inc-category').value = cat;
        document.querySelectorAll('#create-cat-pills .chip').forEach(c => c.classList.remove('active'));
        if (btnEl) btnEl.classList.add('active');
    },

    captureGPS() {
        const label = document.getElementById('gps-coords-text');
        const settings = this.getSettings();
        this.currentLat = null;
        this.currentLng = null;

        if (settings.gps === false) {
            if (label) label.textContent = 'Location unavailable';
            return;
        }

        if (label) label.textContent = 'Locating...';

        if (!navigator.geolocation) {
            if (label) label.textContent = 'Location unavailable';
            return;
        }

        navigator.geolocation.getCurrentPosition(
            pos => {
                this.currentLat = pos.coords.latitude;
                this.currentLng = pos.coords.longitude;
                if (label) {
                    label.textContent =
                        `Lat: ${this.currentLat.toFixed(4)}, Lng: ${this.currentLng.toFixed(4)}`;
                }
            },
            () => {
                this.currentLat = null;
                this.currentLng = null;
                if (label) label.textContent = 'Location unavailable';
            },
            { timeout: 10000, enableHighAccuracy: true, maximumAge: 0 }
        );
    },

    captureFromCamera() {
        if (navigator.camera && window.cordova && window.cordova.platformId !== 'browser') {
            navigator.camera.getPicture(
                imgData => this.setPhotoPreview('data:image/jpeg;base64,' + imgData),
                () => {},
                {
                    quality: 65,
                    destinationType: Camera.DestinationType.DATA_URL,
                    sourceType: Camera.PictureSourceType.CAMERA,
                    correctOrientation: true
                }
            );
        } else {
            document.getElementById('browser-file-input').click();
        }
    },

    uploadFromGallery() {
        if (navigator.camera && window.cordova && window.cordova.platformId !== 'browser') {
            navigator.camera.getPicture(
                imgData => this.setPhotoPreview('data:image/jpeg;base64,' + imgData),
                () => {},
                {
                    quality: 65,
                    destinationType: Camera.DestinationType.DATA_URL,
                    sourceType: Camera.PictureSourceType.PHOTOLIBRARY,
                    correctOrientation: true
                }
            );
        } else {
            document.getElementById('browser-file-input').click();
        }
    },

    handleBrowserFile(e) {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = ev => this.setPhotoPreview(ev.target.result);
        reader.readAsDataURL(file);
    },

    async setPhotoPreview(dataUrl) {
        try {
            const compressed = await this.compressIncidentPhoto(dataUrl);
            this.currentPhotoBase64 = compressed;
            document.getElementById('photo-preview').src = compressed;
            document.getElementById('photo-preview-wrap').classList.remove('hidden');
        } catch (_) {
            this.currentPhotoBase64 = String(dataUrl || '');
            document.getElementById('photo-preview').src = this.currentPhotoBase64;
            document.getElementById('photo-preview-wrap').classList.remove('hidden');
        }
    },

    clearPhoto() {
        this.currentPhotoBase64 = '';
        const imgEl = document.getElementById('photo-preview');
        const wrapEl = document.getElementById('photo-preview-wrap');
        const fileEl = document.getElementById('browser-file-input');
        if (imgEl) imgEl.src = '';
        if (wrapEl) wrapEl.classList.add('hidden');
        if (fileEl) fileEl.value = '';
    },

    compressIncidentPhoto(dataUrl) {
        return new Promise(resolve => {
            const img = new Image();
            img.onload = () => {
                try {
                    const maxWidth = 800;
                    const scale = img.width > maxWidth ? maxWidth / img.width : 1;
                    const width = Math.max(1, Math.round(img.width * scale));
                    const height = Math.max(1, Math.round(img.height * scale));

                    const canvas = document.createElement('canvas');
                    canvas.width = width;
                    canvas.height = height;

                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, width, height);

                    const compressed = canvas.toDataURL('image/jpeg', 0.75);
                    resolve(compressed || String(dataUrl || ''));
                } catch (_) {
                    resolve(String(dataUrl || ''));
                }
            };
            img.onerror = () => resolve(String(dataUrl || ''));
            img.src = dataUrl;
        });
    },

    async submitIncident(e) {
        e.preventDefault();
        if (this._submitting) return;

        const errorEl = document.getElementById('create-error');
        const btn = document.getElementById('submit-incident-btn');
        errorEl.classList.add('hidden');

        if (!this.currentUser || this.currentUser.uid === 'guest') {
            errorEl.textContent = 'Please sign in to report an incident.';
            errorEl.classList.remove('hidden');
            return;
        }

        const title = document.getElementById('inc-title').value.trim();
        const description = document.getElementById('inc-desc').value.trim();
        const category = document.getElementById('inc-category').value;

        if (title.length < 3 || title.length > 100) {
            errorEl.textContent = 'Title must be between 3 and 100 characters.';
            errorEl.classList.remove('hidden');
            return;
        }
        if (description.length > 2000) {
            errorEl.textContent = 'Description must be 2000 characters or fewer.';
            errorEl.classList.remove('hidden');
            return;
        }
        const hasLat = this.currentLat !== null && this.currentLat !== undefined && this.currentLat !== '';
        const hasLng = this.currentLng !== null && this.currentLng !== undefined && this.currentLng !== '';
        if (!hasLat || !hasLng || !Number.isFinite(Number(this.currentLat)) || !Number.isFinite(Number(this.currentLng))) {
            errorEl.textContent = 'Location unavailable. Allow location access (or enable GPS in Settings) and tap Refresh GPS before publishing.';
            errorEl.classList.remove('hidden');
            return;
        }

        this._submitting = true;
        btn.disabled = true;
        let photoDropped = false;

        try {
            let imageDataUrl = this.currentPhotoBase64 || '';

            if (imageDataUrl && imageDataUrl.length >= cwApi.MAX_IMAGE_LENGTH) {
                // Fallback: try a smaller recompression before dropping the photo.
                btn.textContent = 'Preparing photo...';
                imageDataUrl = await this.compressIncidentPhoto(imageDataUrl);
                if (imageDataUrl.length >= cwApi.MAX_IMAGE_LENGTH) {
                    imageDataUrl = '';
                    photoDropped = true;
                }
            }

            btn.textContent = 'Publishing...';

            await cwApi.createIncident({
                title,
                description,
                category,
                lat: Number(this.currentLat),
                lng: Number(this.currentLng),
                imageDataUrl
            });

            document.getElementById('create-form').reset();
            this.clearPhoto();
            this.currentLat = null;
            this.currentLng = null;
            this.selectCreateCategory('Accident', document.querySelector('#create-cat-pills .chip'));
            const gpsLabel = document.getElementById('gps-coords-text');
            if (gpsLabel) gpsLabel.textContent = 'Location unavailable';

            await this.loadIncidents(false);
            this.switchScreen('screen-feed');

            this.showToast(photoDropped
                ? 'Incident published, but the photo was too large and was not included.'
                : 'Incident published successfully.');
        } catch (err) {
            // Keep the form values and preview so the user can retry.
            errorEl.textContent = cwApi.mapError(err);
            errorEl.classList.remove('hidden');
        } finally {
            this._submitting = false;
            btn.disabled = false;
            btn.textContent = 'Submit & Publish Incident';
        }
    },

    /* ---------------- SETTINGS ---------------- */
    openSettings() {
        const settings = this.getSettings();
        document.getElementById('set-alerts').checked = settings.alerts !== false;
        document.getElementById('set-gps').checked = settings.gps !== false;
        this.switchScreen('screen-settings');
    },

    saveSettings() {
        localStorage.setItem('cw_settings', JSON.stringify({
            alerts: document.getElementById('set-alerts').checked,
            gps: document.getElementById('set-gps').checked
        }));
    },

    async clearLocalData() {
        if (!confirm('Clear local cache on this device? This does not delete anything from Firebase.')) return;

        this.purgeLegacyStorage();
        this.myIncidents = [];
        this.showToast('Local cache cleared.');
        await this.loadIncidents(false);
    },

    /* ---------------- PROFILE PHOTO ---------------- */
    getStoredAvatar(uid, email) {
        try {
            const saved = JSON.parse(localStorage.getItem('cw_user') || 'null');
            if (saved && typeof saved === 'object') {
                const sameUid = uid && saved.uid && String(saved.uid) === String(uid);
                const sameEmail = email && saved.email &&
                    String(saved.email).toLowerCase() === String(email).toLowerCase();
                if ((sameUid || sameEmail) && typeof saved.avatarUrl === 'string') {
                    return saved.avatarUrl;
                }
            }
        } catch (_) {}

        try {
            const accounts = JSON.parse(localStorage.getItem('cw_accounts') || '[]');
            if (Array.isArray(accounts)) {
                const match = accounts.find(account =>
                    account && email && account.email &&
                    String(account.email).toLowerCase() === String(email).toLowerCase()
                );
                if (match && typeof match.avatarUrl === 'string') return match.avatarUrl;
            }
        } catch (_) {}

        return '';
    },

    pickProfilePhoto() {
        if (navigator.camera && window.cordova && window.cordova.platformId !== 'browser') {
            navigator.camera.getPicture(
                dataUrl => this.resizeAndSaveProfilePhoto(
                    dataUrl.startsWith('data:') ? dataUrl : 'data:image/jpeg;base64,' + dataUrl
                ),
                () => {},
                {
                    quality: 80,
                    destinationType: Camera.DestinationType.DATA_URL,
                    sourceType: Camera.PictureSourceType.PHOTOLIBRARY,
                    allowEdit: true,
                    targetWidth: 300,
                    targetHeight: 300,
                    correctOrientation: true
                }
            );
        } else {
            const input = document.getElementById('profile-photo-input');
            if (input) input.click();
        }
    },

    handleProfilePhotoFile(e) {
        const file = e.target.files && e.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = ev => this.resizeAndSaveProfilePhoto(ev.target.result);
        reader.readAsDataURL(file);
        e.target.value = '';
    },

    resizeAndSaveProfilePhoto(dataUrl) {
        const img = new Image();
        img.onload = () => {
            try {
                const size = 240;
                const canvas = document.createElement('canvas');
                canvas.width = size;
                canvas.height = size;

                const ctx = canvas.getContext('2d');
                const side = Math.min(img.width, img.height);
                const sx = (img.width - side) / 2;
                const sy = (img.height - side) / 2;
                ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

                const avatarUrl = canvas.toDataURL('image/jpeg', 0.8);
                if (!this.currentUser || typeof this.currentUser !== 'object') {
                    this.currentUser = { uid: '', name: '', email: '' };
                }
                this.currentUser.avatarUrl = avatarUrl;

                const safeUser = {
                    uid: this.currentUser.uid || '',
                    name: this.currentUser.name || '',
                    email: this.currentUser.email || '',
                    avatarUrl
                };
                localStorage.setItem('cw_user', JSON.stringify(safeUser));

                try {
                    const accounts = JSON.parse(localStorage.getItem('cw_accounts') || '[]');
                    if (Array.isArray(accounts)) {
                        const email = String(safeUser.email || '').toLowerCase();
                        let updated = false;
                        const next = accounts.map(account => {
                            if (!account || typeof account !== 'object') return account;
                            if (email && String(account.email || '').toLowerCase() === email) {
                                updated = true;
                                const clean = Object.assign({}, account, { avatarUrl });
                                delete clean.password;
                                delete clean.appPassword;
                                return clean;
                            }
                            return account;
                        });
                        if (!updated && email) {
                            next.push({ email: safeUser.email, name: safeUser.name, uid: safeUser.uid, avatarUrl });
                        }
                        localStorage.setItem('cw_accounts', JSON.stringify(next));
                    }
                } catch (_) {
                    // Ignore cw_accounts update failures; cw_user is the primary avatar cache.
                }

                this.renderProfileAvatar();
            } catch (_) {
                this.showToast('Could not save profile photo.', true);
            }
        };
        img.onerror = () => this.showToast('Could not load the selected photo.', true);
        img.src = dataUrl;
    },

    renderProfileAvatar() {
        const imgEl = document.getElementById('profile-avatar-img');
        const fallbackEl = document.getElementById('profile-avatar-fallback');
        if (!imgEl || !fallbackEl) return;

        const avatarUrl = String((this.currentUser && this.currentUser.avatarUrl) || '');
        if (/^(data:image\/[a-z0-9.+-]+;base64,|https?:\/\/|blob:)/i.test(avatarUrl)) {
            imgEl.onerror = () => {
                imgEl.onerror = null;
                imgEl.removeAttribute('src');
                imgEl.classList.add('hidden');
                fallbackEl.classList.remove('hidden');
            };
            imgEl.src = avatarUrl;
            imgEl.classList.remove('hidden');
            fallbackEl.classList.add('hidden');
        } else {
            imgEl.onerror = null;
            imgEl.removeAttribute('src');
            imgEl.classList.add('hidden');
            fallbackEl.classList.remove('hidden');
        }
    },

    /* ---------------- MY PROFILE / MY REPORTS ---------------- */
    async openMyReports() {
        if (!this.requireAuth('Please sign in to report an incident')) return;

        const user = this.currentUser || { name: 'Citizen Reporter', email: '', uid: '' };
        document.getElementById('profile-display-name').textContent = user.name || 'Citizen Reporter';
        document.getElementById('profile-display-email').textContent = user.email || '';
        this.renderProfileAvatar();

        try {
            this.myIncidents = await cwApi.fetchMyIncidents(user.uid);
        } catch (err) {
            this.myIncidents = [];
            this.showToast(cwApi.mapError(err), true);
        }

        this.renderMyReports();
        this.switchScreen('screen-my-reports');
    },

    renderMyReports() {
        const count = this.myIncidents.length;
        document.getElementById('profile-report-count').textContent = String(count);
        document.getElementById('my-submitted-paren').textContent = `(${count})`;

        const container = document.getElementById('my-reports-container');

        if (count === 0) {
            container.innerHTML = '<p style="text-align:center;color:#94A3B8;padding:30px 0;">You have not reported any incidents yet.</p>';
            return;
        }

        container.innerHTML = this.myIncidents.map(inc => {
            const category = inc.category || 'Incident';
            const coords = `${this.formatCoord(inc.lat)}&deg; N, ${this.formatCoord(inc.lng)}&deg; E`;
            const image = this.escapeHtml(this.incidentImage(inc));

            return `
                <div class="my-report-row-card">
                    <img src="${image}" alt="${this.escapeHtml(inc.title)}" class="my-row-thumb" ${this.imageOnErrorAttr()} />
                    <div class="my-row-mid">
                        <span class="my-cat-badge ${category === 'Fire' ? 'fire' : ''}">${this.escapeHtml(category)}</span>
                        <h4 class="my-row-title">${this.escapeHtml(inc.title)}</h4>
                        <div class="my-row-gps">&#128205; ${coords}</div>
                        <div class="my-row-status-line">
                            <span class="published-pill">Published</span>
                            <span class="time-muted">${this.escapeHtml(this.formatDate(inc.createdAt))}</span>
                        </div>
                    </div>
                    <button type="button" class="btn-trash-red" data-id="${this.escapeHtml(inc.id)}" onclick="app.deleteMyReport(this.dataset.id)" title="Delete Incident">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                            <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
                        </svg>
                    </button>
                </div>
            `;
        }).join('');
    },

    async deleteMyReport(id) {
        if (!id) return;
        if (!confirm('Delete this submitted incident permanently?')) return;

        try {
            await cwApi.deleteIncident(id);
            this.myIncidents = this.myIncidents.filter(item => String(item.id) !== String(id));
            this.incidents = this.incidents.filter(item => String(item.id) !== String(id));
            this.updateFeedIndicators();
            this.renderFeed();
            await this.openMyReports();
            this.showToast('Incident deleted.');
        } catch (err) {
            this.showToast(cwApi.mapError(err), true);
        }
    }
};

document.addEventListener('deviceready', () => app.init(), false);
if (!window.cordova) {
    window.addEventListener('DOMContentLoaded', () => app.init());
}
