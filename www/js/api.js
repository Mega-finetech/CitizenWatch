const cwApi = {
    COLLECTION: 'incidents',
    MAX_IMAGE_LENGTH: 700000,
    CATEGORIES: ['Accident', 'Fighting', 'Rioting', 'Fire', 'Medical'],

    /* ---------------- ERRORS ---------------- */
    mapError(error) {
        const raw = (error && (error.code || error.message)) || '';
        const match = String(raw).match(
            /(auth\/[a-z0-9-]+|permission-denied|unavailable|failed-precondition|not-found|already-exists|resource-exhausted|invalid-argument)/i
        );
        const code = match ? match[1].toLowerCase() : '';

        const messages = {
            'auth/email-already-in-use': 'That email address is already registered. Try signing in instead.',
            'auth/invalid-credential': 'The email or password is incorrect.',
            'auth/wrong-password': 'The password is incorrect.',
            'auth/user-not-found': 'No account exists with that email address.',
            'auth/weak-password': 'Password is too weak. Use at least 6 characters.',
            'auth/invalid-email': 'Please enter a valid email address.',
            'auth/network-request-failed': 'Network error. Check your internet connection and try again.',
            'auth/too-many-requests': 'Too many attempts. Please wait a moment and try again.',
            'auth/operation-not-allowed': 'Email and password sign-in is not enabled for this app.',
            'auth/unauthorized-domain': 'This domain is not authorized for Firebase sign-in.',
            'permission-denied': 'You do not have permission to do that. Please sign in again.',
            'unavailable': 'The server is unreachable right now. Check your connection and try again.',
            'failed-precondition': 'The server needs an index for this query. Please contact support.',
            'not-found': 'That record no longer exists.',
            'already-exists': 'That record already exists.',
            'resource-exhausted': 'The service is busy. Please try again shortly.',
            'invalid-argument': 'Some of the submitted information is invalid.'
        };

        if (code && messages[code]) return messages[code];

        const fallback = error && error.message
            ? String(error.message)
                .replace(/^Firebase:\s*/i, '')
                .replace(/\s*\([^)]*\)\.?$/i, '')
                .trim()
            : '';

        return fallback && fallback !== 'Error'
            ? fallback
            : 'Something went wrong. Please try again.';
    },

    /* ---------------- HELPERS ---------------- */
    _toDate(value) {
        if (!value) return null;
        if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
        if (typeof value.toDate === 'function') {
            const date = value.toDate();
            return date instanceof Date && !isNaN(date.getTime()) ? date : null;
        }
        if (typeof value.seconds === 'number') {
            return new Date(value.seconds * 1000);
        }
        const date = new Date(value);
        return isNaN(date.getTime()) ? null : date;
    },

    _normalize(doc) {
        const data = doc.data() || {};
        const lat = Number(data.lat);
        const lng = Number(data.lng);

        const image = data.image || data.imageUrl || data.photoUrl || '';

        return {
            id: doc.id,
            title: data.title || '',
            description: data.description || '',
            category: data.category || '',
            lat: Number.isFinite(lat) ? lat : 0,
            lng: Number.isFinite(lng) ? lng : 0,
            image,
            imageUrl: image,
            photoUrl: image,
            authorUid: data.authorUid || '',
            authorName: data.authorName || '',
            authorEmail: data.authorEmail || '',
            createdAt: this._toDate(data.createdAt)
        };
    },

    _mapUser(user) {
        const email = user.email || '';
        const name = (user.displayName || '').trim() || email.split('@')[0] || 'Citizen Reporter';
        return { uid: user.uid, name, email };
    },

    _incidentQuery() {
        return db.collection(this.COLLECTION)
            .orderBy('createdAt', 'desc')
            .limit(30);
    },

    /* ---------------- AUTHENTICATION ---------------- */
    async signUp(name, email, password) {
        const cleanName = String(name || '').trim();
        const cleanEmail = String(email || '').trim();
        const credential = await auth.createUserWithEmailAndPassword(cleanEmail, password);

        await credential.user.updateProfile({ displayName: cleanName });

        return {
            uid: credential.user.uid,
            name: cleanName || cleanEmail.split('@')[0] || 'Citizen Reporter',
            email: credential.user.email || cleanEmail
        };
    },

    async signIn(email, password) {
        const credential = await auth.signInWithEmailAndPassword(
            String(email || '').trim(),
            password
        );
        return this._mapUser(credential.user);
    },

    async signOut() {
        await auth.signOut();
    },

    async resetPassword(email) {
        await auth.sendPasswordResetEmail(String(email || '').trim());
    },

    onAuthChange(callback) {
        return auth.onAuthStateChanged(user => {
            callback(user ? this._mapUser(user) : null);
        });
    },

    /* ---------------- INCIDENTS ---------------- */
    async fetchIncidents() {
        const snapshot = await this._incidentQuery().get();
        return snapshot.docs.map(doc => this._normalize(doc));
    },

    async fetchMyIncidents(uid) {
        // No orderBy here: avoids needing a composite authorUid + createdAt index.
        const snapshot = await db.collection(this.COLLECTION)
            .where('authorUid', '==', uid)
            .get();

        return snapshot.docs
            .map(doc => this._normalize(doc))
            .sort((a, b) => {
                const aTime = a.createdAt ? a.createdAt.getTime() : 0;
                const bTime = b.createdAt ? b.createdAt.getTime() : 0;
                return bTime - aTime;
            });
    },

    async createIncident(incident) {
        const user = auth.currentUser;
        if (!user) {
            throw new Error('You must be signed in to report an incident.');
        }

        const title = String(incident.title || '').trim();
        const description = String(incident.description || '').trim();
        const category = String(incident.category || '');
        const hasLat = incident.lat !== null && incident.lat !== undefined && incident.lat !== '';
        const hasLng = incident.lng !== null && incident.lng !== undefined && incident.lng !== '';
        const lat = Number(incident.lat);
        const lng = Number(incident.lng);

        if (title.length < 3 || title.length > 100) {
            throw new Error('Title must be between 3 and 100 characters.');
        }
        if (description.length > 2000) {
            throw new Error('Description must be 2000 characters or fewer.');
        }
        if (!this.CATEGORIES.includes(category)) {
            throw new Error('Please choose a valid incident category.');
        }
        if (!hasLat || !hasLng || !Number.isFinite(lat) || !Number.isFinite(lng)) {
            throw new Error('A valid GPS location is required before publishing.');
        }

        const data = {
            title,
            description,
            category,
            lat,
            lng,
            authorUid: user.uid,
            authorName: (user.displayName || '').trim() || (user.email || '').split('@')[0] || 'Citizen Reporter',
            authorEmail: user.email || '',
            createdAt: firebase.firestore.FieldValue.serverTimestamp()
        };

        if (incident.imageDataUrl) {
            const image = String(incident.imageDataUrl);
            if (!/^data:image\/jpeg;base64,/i.test(image)) {
                throw new Error('The photo must be a JPEG image.');
            }
            if (image.length >= this.MAX_IMAGE_LENGTH) {
                throw new Error('The photo is too large. Remove it or choose a smaller image.');
            }
            data.image = image;
        }

        const ref = await db.collection(this.COLLECTION).add(data);
        return { id: ref.id };
    },

    async deleteIncident(id) {
        if (!id) throw new Error('Missing incident id.');
        await db.collection(this.COLLECTION).doc(String(id)).delete();
    },

    subscribeToIncidents(onNew, onError) {
        let firstSnapshot = true;
        const query = this._incidentQuery();

        return query.onSnapshot(snapshot => {
            if (firstSnapshot) {
                firstSnapshot = false;
                return;
            }

            snapshot.docChanges().forEach(change => {
                if (change.type !== 'added') return;
                const incident = this._normalize(change.doc);
                if (!incident.createdAt) return; // pending local write
                onNew(incident);
            });
        }, error => {
            if (typeof onError === 'function') onError(error);
        });
    }
};
