import { addTooltip, removeTooltip, clearTooltip } from "./Tooltip.js";
import SearchEngine from "./SearchEngine.js";
import DiceRoller from "./DiceRoller.js";
import {
    attachNoteEditor,
    attachNoteTagButtons,
    getNoteEditorValue,
    refreshNoteEditor
} from "./NoteEditor.js";
import FirebaseData from "./firebase/firebase.js";

const NOTE_TEMPLATES = [
    {
        name: "temp-Character",
        html: `<h2>Character</h2>
<details open>
    <summary>Core</summary>
    <ul>
        <li>HP:20<textarea id="hp"></textarea></li>
        <li>AC:10<textarea id="ac"></textarea></li>
    </ul>
</details>
<details>
    <summary>Stats</summary>
    <ul>
        <li><keyword>Str:5</keyword>:20</li>
        <li><keyword>Dex:5</keyword>:20</li>
        <li><keyword>Con:5</keyword>:20</li>
        <li><keyword>Int:5</keyword>:20</li>
        <li><keyword>Wis:5</keyword>:20</li>
        <li><keyword>Chr:5</keyword>:20</li>
    </ul>
</details>
<details>
    <summary>Items</summary>
    <ul>
        <li><value>Rope:50ft</value></li>
    </ul>
</details>
<details>
    <summary>Simple actions</summary>
    <li><textarea id="attack-1"></textarea></li>
    <details>
        <summary>Simple swing</summary>
        <p>Does [1d6(+Dex)] slashing damage</p>
    </details>
</details>
<details>
    <summary>Plain infomation</summary>
    <p>hello</p>
</details>`
    }
];

export default class Notes {
    constructor(mapMaker){
        this.mapMaker = mapMaker;
        this.searchEngine = new SearchEngine(this.mapMaker);
        this.diceRoller = new DiceRoller();
        this.mapMaker.firebase = new FirebaseData();
        this.mapMaker.notes.templates ??= [];
        this.noteHistory = new Map();
        this.historyApplying = false;
        this.messages = []; // [{sender, message, timestamp}]
        this.deviceId = this.getDeviceId();
    }
    getDeviceId() {
        const storedId = localStorage.getItem("deviceId");
        if (storedId) {
            return storedId;
        }
        else {
            const newId = crypto.randomUUID();
            localStorage.setItem("deviceId", newId);
            return newId;
        }
    }
    async load(){
        const uploadId = new URLSearchParams(window.location.search).get("upload");
        if (uploadId) {
            this.mapMaker.saver.disable();
            try {
                const uploadedNotes = await this.mapMaker.firebase.load(uploadId);
                if (!uploadedNotes || typeof uploadedNotes !== "object" || Array.isArray(uploadedNotes)) {
                    throw new Error(`No notes were found for upload "${uploadId}".`);
                }
                this.mapMaker.notes = uploadedNotes;
                this.mapMaker.notes.keywords ??= [];
                this.mapMaker.notes.templates ??= [];
                this.mapMaker.uploadMode = true;
            } catch (error) {
                console.error(`Failed to load uploaded notes from "${uploadId}".`, error);
                const message = error instanceof Error ? error.message : String(error);
                alert(`Failed to load uploaded notes from "${uploadId}".\n\n${message}`);
            }
        }

        this.loadNoteButtons();
        // start with the note browser open
        showElms(document.querySelector("#notes > main"), "section.area", "noteBrowser");
        showElms(document.querySelector("#notes > main #mainNoteControls"), "button", "");
        this.generateCatagories();

        // if notes header is pressed, toggle main note area
        const notesHeader = document.getElementById("notesHeader");
        notesHeader.addEventListener("click", () => {
            console.log("Notes header clicked");
            const mainNoteArea = document.getElementById("notesMain");
            if (!document.getElementById("tileContainer").checkVisibility()) {
                const instructions = document.getElementById("instructions");
                if (mainNoteArea.classList.contains("hidden")) {
                    instructions.classList.add("hide");
                    document.getElementById("close-instructions").textContent = "Open Information";
                }
            }
            mainNoteArea.classList.toggle("hidden");
            // shrink notes area to just header size
            const notes = document.getElementById("notes");
            if (mainNoteArea.classList.contains("hidden")) {
                notes.style.height = "3rem";
            } else {
                notes.style.height = "auto";
            }
        });
        // if notes header is held for 1 second, full-screen the notes area
        let notesHeaderHoldTimeout;
        notesHeader.addEventListener("mousedown", () => {
            notesHeaderHoldTimeout = setTimeout(() => {
                document.body.classList.toggle("notes-fullscreen");
                // if on, hide the toolbar & infomation button
                if (document.body.classList.contains("notes-fullscreen")) {
                    document.getElementById("toolbar").classList.add("hide");
                    document.getElementById("tileContainer").classList.add("hide");
                    document.getElementById("buttonContainer").classList.add("hide");
                    document.getElementById("instructions").classList.add("hide");
                    document.getElementById("close-instructions").classList.add("hide");
                } else {
                    document.getElementById("toolbar").classList.remove("hide");
                    document.getElementById("tileContainer").classList.remove("hide");
                    document.getElementById("buttonContainer").classList.remove("hide");
                    document.getElementById("close-instructions").classList.remove("hide");
                }
            }, 1000);
        });
        notesHeader.addEventListener("mouseup", () => {
            clearTimeout(notesHeaderHoldTimeout);
        });
        notesHeader.addEventListener("mouseleave", () => {
            clearTimeout(notesHeaderHoldTimeout);
        });

        if (window.matchMedia("(max-width: 600px)").matches) {
            document.getElementById("notesMain").classList.add("hidden");
        }

        if (this.mapMaker.uploadMode) {
            document.body.classList.add("notes-fullscreen");
            document.body.dataset.uploadMode = "true";
            document.getElementById("mapCanvas").classList.add("hide");
            document.getElementById("toolbar").classList.add("hide");
            document.getElementById("tileContainer").classList.add("hide");
            document.getElementById("buttonContainer").classList.add("hide");
            document.getElementById("instructions").classList.add("hide");
            document.getElementById("close-instructions").classList.add("hide");
            document.getElementById("notesMain").classList.remove("hidden");
            document.getElementById("notes").style.height = "auto";
        }
        this.loadMessages();
    }
    loadMessages(){
        // attach to firebase.onDiff
        // for now we just update the message board with the latest messages
        this.mapMaker.firebase.onDiff((diff, sender) => {
            // if we don't already have this message, add it to the messages array
            if (!this.messages.some(msg => msg.hash === diff.hash)) {
                this.messages.push(diff);
                this.messages.sort((a, b) => a.timestamp - b.timestamp);
            }
            this.updateMessages();
        });
    }
    saveCurrentNote() {
        const input = document.getElementById("noteInput");
        this.mapMaker.serverManager?.beginEdit();

        try {
            if (Number.isInteger(this.editingTemplateIndex)) {
                const template = this.mapMaker.notes.templates?.[this.editingTemplateIndex];
                if (template) {
                    template.html = input.value;
                }
                return;
            }

            if (!this.mapMaker.currentNoteKey) return;

            const text = getNoteEditorValue(input).trim();
            const variableRegex = /<var\s+key=["']([^"']+)["']>([\s\S]*?)<\/var>/gi;
            let match;

            while ((match = variableRegex.exec(text)) !== null) {
                const key = match[1].trim();

                if (!key) {
                    continue;
                }

                this.mapMaker.notes[`var_${key}`] = match[2];
            }

            if (text === "") {
                delete this.mapMaker.notes[this.mapMaker.currentNoteKey];
                return;
            }
            if (!this.mapMaker.notes[this.mapMaker.currentNoteKey]) {
                this.mapMaker.notes[this.mapMaker.currentNoteKey] = {
                    "color": "#ff000033",
                    "text": text
                };
            } else {
                this.mapMaker.notes[this.mapMaker.currentNoteKey].text = text;
            }
        } finally {
            this.mapMaker.serverManager?.endEdit();
        }
    }
    isIgnoredNote(note) {
        return this.mapMaker.uploadMode &&
            typeof note?.text === "string" &&
            note.text.trimStart().startsWith("#ignore");
    }
    isMarkedIgnoredNote(note) {
        return typeof note?.text === "string" &&
            note.text.trimStart().startsWith("#ignore");
    }
    markIgnoredNoteButton(button, note) {
        if (this.isMarkedIgnoredNote(note)) {
            button.classList.add("nav-note-ignored");
        }
    }
    getNoteHistoryKey() {
        if (Number.isInteger(this.editingTemplateIndex)) {
            return `template:${this.editingTemplateIndex}`;
        }

        return this.mapMaker.currentNoteKey ? `note:${this.mapMaker.currentNoteKey}` : null;
    }
    resetNoteHistory(value) {
        const key = this.getNoteHistoryKey();
        if (!key) return;

        this.noteHistory.set(key, {
            undo: [value],
            redo: []
        });
    }
    recordNoteHistory(value) {
        if (this.historyApplying) return;

        const key = this.getNoteHistoryKey();
        if (!key) return;

        let history = this.noteHistory.get(key);
        if (!history) {
            this.resetNoteHistory(value);
            return;
        }

        if (history.undo.at(-1) === value) return;

        history.undo.push(value);
        if (history.undo.length > 33) history.undo.shift();
        history.redo = [];
    }
    changeNoteHistory(direction) {
        const key = this.getNoteHistoryKey();
        const history = key ? this.noteHistory.get(key) : null;
        if (!history) return;

        if (direction === "undo") {
            if (history.undo.length < 2) return;

            history.redo.push(history.undo.pop());
        } else {
            if (!history.redo.length) return;

            history.undo.push(history.redo.pop());
        }

        const input = document.getElementById("noteInput");
        this.historyApplying = true;
        input.value = history.undo.at(-1);
        refreshNoteEditor(input);
        this.saveCurrentNote();
        this.historyApplying = false;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus();
    }
    loadNoteButtons(){
        // Region and tile notes

        // noteInput: text area for note input/display
        const noteInput = document.getElementById("noteInput");
        attachNoteEditor(noteInput);
        const hr = document.createElement("hr");
        noteInput.parentNode.appendChild(hr);
        attachNoteTagButtons(noteInput, document.getElementById("note-tag-controls"));
        noteInput.addEventListener("input", () => {
            this.recordNoteHistory(getNoteEditorValue(noteInput));
            this.saveCurrentNote();
        });
        noteInput.addEventListener("keydown", event => {
            const modifier = event.ctrlKey || event.metaKey;
            if (!modifier || event.altKey || event.key.toLowerCase() !== "z") return;

            event.preventDefault();
            this.changeNoteHistory(event.shiftKey ? "redo" : "undo");
        });

        document.getElementById("close-note-keyboard").addEventListener("click", () => {
            document.activeElement?.blur();
        });

        // removeNoteButton: button to remove the current note
        const removeNoteButton = document.getElementById("note-remove");
        removeNoteButton.addEventListener("click", () => {
            if (!this.mapMaker.currentNoteKey) return;
            delete this.mapMaker.notes[this.mapMaker.currentNoteKey];
            noteInput.value = "";
            this.renderNote(null);
            // go back to the note browser
            showElms(document.querySelector("#notes > main"), "section.area", "noteBrowser");
            showElms(document.querySelector("#notes > main #mainNoteControls"), "button", "");
            this.generateCatagories();
            clearTooltip();
        });

        // browseNotes
        const browseNotes = document.getElementById("note-browse");
        browseNotes.addEventListener("click", () => {
            this.editingTemplateIndex = null;
            showElms(document.querySelector("#notes > main"), "section.area", "noteBrowser");
            if (this.mapMaker.currentNoteKey) {
                showElms(document.querySelector("#notes > main #mainNoteControls"), "button", "");
            } else {
                showElms(document.querySelector("#notes > main #mainNoteControls"), "button", "");
            }
            this.generateCatagories();
            clearTooltip();
        });
        // show note (aka back - find current from scope)
        const showNote = document.getElementById("note-show");
        showNote.addEventListener("click", () => {
            // go to display area note
            const scope = this.mapMaker.zoomLevel;
            if (scope = "1"){ // tile notes
                //goto the note for the last picked tile
                showElms(document.querySelector("#notes > main"), "section.area", "displayAreaNote");
                showElms(document.querySelector("#notes > main #mainNoteControls"), "button", "note-browse", "note-edit", "note-remove");
                this.renderNote(this.mapMaker.tileEngine.getNoteAtPicked());
            }
        });

        // editNotes
        const editNotes = document.getElementById("note-edit");
        editNotes.addEventListener("click", () => {
            // update menu
            showElms(document.querySelector("#notes > main"), "section.area", "noteEdit");
                showElms(document.querySelector("#notes > main #mainNoteControls"), "button", "note-edit-back", "note-remove", "close-note-keyboard");

            // if a note exists, highlight the color button for that note if able to
            if (this.mapMaker.currentNoteKey && this.mapMaker.notes[this.mapMaker.currentNoteKey]) {
                const note = this.mapMaker.notes[this.mapMaker.currentNoteKey];
                const colorButtons = document.querySelectorAll("#noteEdit .color");
                colorButtons.forEach(button => {
                    if (button.dataset.color === note.color) {
                        button.classList.add("selected");
                        button.style.opacity = "1";
                    } else {
                        button.classList.remove("selected");
                        button.style.opacity = "0.5";
                    }
                });
            }
            clearTooltip();
        })
        const editBack = document.getElementById("note-edit-back");
        editBack.addEventListener("click", () => {
            if (Number.isInteger(this.editingTemplateIndex)) {
                this.editingTemplateIndex = null;
                document.getElementById("noteInput").value = "";
                showElms(document.querySelector("#notes > main"), "section.area", "noteBrowser");
                showElms(document.querySelector("#notes > main #mainNoteControls"), "button", "");
                this.generateCatagories("Templates");
                clearTooltip();
                return;
            }

            // go to display area note
            showElms(document.querySelector("#notes > main"), "section.area", "displayAreaNote");
            showElms(document.querySelector("#notes > main #mainNoteControls"), "button", "note-browse", "note-edit", "note-remove");
            this.renderNote(this.mapMaker.notes[this.mapMaker.currentNoteKey]);
            clearTooltip();
        });

        // add event to all the .color buttons in the noteEdit section
        const colorButtons = document.querySelectorAll("#noteEdit .color");
        colorButtons.forEach(button => {
            button.addEventListener("click", () => {
                if (!this.mapMaker.currentNoteKey) return;
                if (!this.mapMaker.notes[this.mapMaker.currentNoteKey]) {
                    this.mapMaker.notes[this.mapMaker.currentNoteKey] = {
                        "color": button.dataset.color,
                        "text": ""
                    };
                } else {
                    this.mapMaker.notes[this.mapMaker.currentNoteKey].color = button.dataset.color;
                    // update the selected class on the buttons
                    colorButtons.forEach(btn => btn.classList.remove("selected"));
                    button.classList.add("selected");
                    // also up the alpha of the selected color to 1, set the others to 0.2
                    colorButtons.forEach(btn => {
                        if (btn === button) {
                            btn.style.opacity = "1";
                        } else {
                            btn.style.opacity = "0.5";
                        }
                    });
                }
                this.renderNote(this.mapMaker.notes[this.mapMaker.currentNoteKey]);
            });
        });  

        // searchNotes
        const searchNotes = document.getElementById("note-search");
        const noteBrowserInput = document.getElementById("noteBrowserInput");
        searchNotes.addEventListener("click", () => {
            noteBrowserInput.classList.remove("hide");
            searchNotes.classList.add("hide");
            noteBrowserInput.focus();
            clearTooltip();
        });
        // if we unfocus the noteBrowserInput, hide it and show the search button again
        noteBrowserInput.addEventListener("blur", () => {
            noteBrowserInput.classList.add("hide");
            searchNotes.classList.remove("hide");
            clearTooltip();
        });
        noteBrowserInput.addEventListener("keydown", (event) => {
            if (event.key === "Enter") {
                event.preventDefault();
                noteBrowserInput.blur();
            }
        });
        noteBrowserInput.addEventListener("input", async () => {
            const query = noteBrowserInput.value.trim();
            if (query === "") {
                this.generateCatagories();
                return;
            }
            const results = await this.searchEngine.search(query);
            // clear the existing catagories
            const noteBrowser = document.getElementById("note-browser-main");
            const catagories = noteBrowser.querySelectorAll("details");
            catagories.forEach(catagory => {
                catagory.remove();
            })
            // remove the hr's
            const hrs = noteBrowser.querySelectorAll("hr");
            hrs.forEach(hr => {
                hr.remove();
            });
            // add one for decoration
            const decorHr = document.createElement("hr");
            decorHr.style.margin = "0.5rem 0";
            decorHr.style.width = "50%";
            decorHr.style.marginLeft = "auto";
            decorHr.style.marginRight = "auto";
            noteBrowser.appendChild(decorHr);
            // create a new catagory for the search results
            const searchDetails = document.createElement("details");
            searchDetails.setAttribute("open", "");
            searchDetails.id = "Search Results";
            const searchSummary = document.createElement("summary");
            searchSummary.textContent = `Search Results (${results.length})`;
            searchDetails.appendChild(searchSummary);
            // add hr
            const hr = document.createElement("hr");
            hr.style.margin = "0.5rem 0";
            searchDetails.appendChild(hr);

            const searchFieldset = document.createElement("fieldset");
            searchFieldset.id = "note-browser-search-results";
            searchFieldset.classList.add("plain");
            searchDetails.appendChild(searchFieldset);
            // for each result, create a button in the searchFieldset
            for (const result of results) {
                const resultButton = document.createElement("button");
                resultButton.classList.add("nav-note");
                resultButton.textContent = result.key;
                this.markIgnoredNoteButton(resultButton, result);
                // set the button's background color to the note's color
                if (result.color) {
                    resultButton.style.backgroundColor = result.color;
                } else {
                    resultButton.style.backgroundColor = "#cba778"; // default color
                }
                resultButton.addEventListener("click", () => {
                    this.goto(result.key);
                });
                searchFieldset.appendChild(resultButton);
            }
            noteBrowser.appendChild(searchDetails);
        });

        // 'go' button 
        // center camera on the note's region/tile, if applicable
        const goButton = document.getElementById("note-goto");
        goButton.addEventListener("click", () => {
            const tileRegex = /^(\d+)_(\d+)_(\d+)_(\d+)$/;
            const regionRegex = /^(\d+)_(\d+)$/;
            const marker = this.mapMaker.markers.find(item => item.note === this.mapMaker.currentNoteKey);
            if (tileRegex.test(this.mapMaker.currentNoteKey)) {
                this.mapMaker.TileEngine.centerCamera(this.mapMaker.currentNoteKey);
            }
            if (regionRegex.test(this.mapMaker.currentNoteKey)) {
                this.mapMaker.RegionEngine.centerCamera(this.mapMaker.currentNoteKey);
            }
            if (marker) {
                const viewportWidth = this.mapMaker.canvas.width / this.mapMaker.dpi;
                const viewportHeight = this.mapMaker.canvas.height / this.mapMaker.dpi;
                this.mapMaker.camera.x = marker.x - viewportWidth / (2 * this.mapMaker.camera.zoom);
                this.mapMaker.camera.y = marker.y - viewportHeight / (2 * this.mapMaker.camera.zoom);
            }
            clearTooltip();
        })
        this.generateCatagories();
    }
    goto(key, textareaId = null, textareaOwnerKey = key){
        this.mapMaker.currentNoteKey = key;
        showElms(document.querySelector("#notes > main"), "section.area", "displayAreaNote");
        showElms(document.querySelector("#notes > main #mainNoteControls"), "button", "note-browse", "note-edit", "note-remove");
        this.textareaOwnerKey = textareaOwnerKey;
        this.renderNote(this.mapMaker.notes[key]);
        this.textareaOwnerKey = null;
        if (textareaId) {
            document.getElementById(textareaId)?.focus();
        }
        // if this is a region or tile note, show the Go button
        const regex = /^(\d+)_(\d+)_(\d+)_(\d+)$/;
        const tileRegex = /^(\d+)_(\d+)$/;
        const marker = this.mapMaker.markers.find(item => item.note === key);
        if (regex.test(key) || tileRegex.test(key) || marker) {
            showElms(document.querySelector("#notes > main #mainNoteControls"), "button", "note-browse", "note-edit","note-goto");
        }

    }
    
    gotoMarker(marker, edit=false) {
        const markerNote = this.mapMaker.notes[marker.note];
        const targetKey = markerNote?.goto;
        // if the marker does not have a goto, scroll to it in the note browser
        
        if (!targetKey || edit) {
            // generate the catagories and scroll to the marker's note button
            showElms(document.querySelector("#notes > main"), "section.area", "noteBrowser");
            if (this.mapMaker.currentNoteKey) {
                showElms(document.querySelector("#notes > main #mainNoteControls"), "button", "");
            } else {
                showElms(document.querySelector("#notes > main #mainNoteControls"), "button", "");
            }
            this.generateCatagories("Markers");
            // find the button for this marker's note
            const id = marker.id;
            // get from cached markers
            const markerButton = this.cached_markers?.[id];
            // open it via click event
            if (markerButton) {
                markerButton.click();
                // scroll 
                markerButton.scrollIntoView({ behavior: "smooth", block: "center"});
            }
            return;
        }

        const targetMarkers = this.mapMaker.markers.filter(candidate =>
            this.mapMaker.notes[candidate.note]?.goto === targetKey
        );
        const targetIndex = targetMarkers.indexOf(marker);
        this.goto(targetKey, `${targetKey}-${targetIndex + 1}`, marker.note);


    }

    editTemplate(index) {
        const template = this.mapMaker.notes.templates?.[index];
        if (!template) return;

        this.editingTemplateIndex = index;
        document.getElementById("noteInput").value = template.html;
        refreshNoteEditor(document.getElementById("noteInput"));
        this.resetNoteHistory(template.html);
        showElms(document.querySelector("#notes > main"), "section.area", "noteEdit");
        showElms(
            document.querySelector("#notes > main #mainNoteControls"),
            "button",
            "note-edit-back",
            "close-note-keyboard"
        );
        document.getElementById("noteInput").focus();
        clearTooltip();
    }
    /**
     * Expands paste tags using saved note variables.
     * @param {string} text - Note text containing paste tags.
     * @returns {string} Note text with variables expanded.
     */
    expandNoteVariables(text) {
        const pasteRegex = /<paste(?:\s+key=["']([^"']+)["'])?\s*>([\s\S]*?)<\/paste>/gi;
        const shortPasteRegex = /<paste\s+([^<>]+?)\s*\/?>/gi;

        let result = text;

        for (let pass = 0; pass < 10; pass++) {
            let changed = false;

            result = result.replace(pasteRegex, (match, attributeKey, content) => {
                const key = (attributeKey || content).trim();
                const variable = this.mapMaker.notes[`var_${key}`];

                if (variable === undefined) {
                    return match;
                }

                changed = true;
                return variable;
            });

            result = result.replace(shortPasteRegex, (match, key) => {
                const variable = this.mapMaker.notes[`var_${key.trim()}`];

                if (variable === undefined) {
                    return match;
                }

                changed = true;
                return variable;
            });

            if (!changed) {
                break;
            }
        }

        return result;
    }

    renderNote(note) {
        const existingStyles = document.querySelectorAll("style.note-style");
        existingStyles.forEach(style => style.remove());

        const displayArea = document.getElementById("noteDisplay");
        displayArea.innerHTML = "";

        const noteInput = document.getElementById("noteInput");
        noteInput.value = "";
        refreshNoteEditor(noteInput);

        this.resetNoteHistory("");

        if (!note) return;

        noteInput.value = note.text;
        refreshNoteEditor(noteInput);
        this.resetNoteHistory(note.text);

        const noteText = document.createElement("p");
        const formattedText = this.mapMaker.uploadMode
            ? note.text.replace(/^\s*#ignore\b[^\r\n]*(?:\r?\n|$)/i, "")
            : note.text;
        noteText.innerHTML = this.expandNoteVariables(formattedText);
        displayArea.appendChild(noteText);

        const localValues = this.parseValueTags(noteText);
        const localKeywords = this.parseLocalKeywordTags(noteText);
        this.parseRandomTags(noteText, {
            ...localValues,
            ...localKeywords.values
        });

        this.parseNoteLayoutTags(noteText);
        this.parseRollTables(noteText, {
            ...localValues,
            ...localKeywords.values
        });
        this.parseNoteTextareas(noteText, note);
        this.parseDiceExpressions(noteText, {
            ...localValues,
            ...localKeywords.values
        });

        for (const { name, tooltip } of localKeywords.declarations) {
            this.linkNoteText(noteText, name, span => {
                addTooltip(span, tooltip);
            });
        }

        // I will go back later and make it O((Keywords+Globals)*1) instead of O((Keywords*Globals(global note text))*Note text) but for now this is fine.
        for (const keyword of this.mapMaker.notes["keywords"]) {
            this.linkNoteText(noteText, keyword.text, span => {
                span.dataset.keyword = keyword.id;
                span.style.color = keyword.color;
            });
        }

        for (const key in this.mapMaker.notes) {
            if (!key.startsWith("global_") && !key.startsWith("character_")) continue;

            const globalNote = this.mapMaker.notes[key];
            if (!globalNote) continue;

            const title = key.replace(/^(global_|character_)/, "");
            if (title === key) continue;
            if (!title) continue;

            this.linkNoteText(noteText, title, span => {
                span.dataset.globalNote = key;
                span.style.cursor = "pointer";
            });
        }

        noteText.querySelectorAll("[data-global-note]").forEach(span => {
            const key = span.dataset.globalNote;

            span.addEventListener("click", () => {
                this.goto(key);
            });
        });

        noteText.querySelectorAll("[data-keyword]").forEach(span => {
            const keyword = this.mapMaker.notes["keywords"].find(
                keyword => String(keyword.id) === span.dataset.keyword
            );

            if (!keyword) return;

            if (keyword.tooltip) {
                addTooltip(span, keyword.tooltip);
            }

            if (!keyword.goto) return;

            span.style.cursor = "pointer";
            span.addEventListener("click", () => {
                removeTooltip(span);
                this.goto(keyword.goto);
            });
        });

        const styleTag = noteText.querySelector("style");
        if (styleTag) {
            const style = document.createElement("style");
            style.innerHTML = styleTag.innerHTML;
            style.classList.add("note-style");
            document.head.appendChild(style);
        }
    }

    /**
     * Restores editable textarea values and saves changes to the current note.
     * Textarea ids or names provide stable keys for multiple fields in one note.
     *
     * @param {HTMLElement} container
     * @param {Object} note
     */
    parseNoteTextareas(container, note) {
        const textareas = container.querySelectorAll("textarea");
        if (!textareas.length) return;

        const noteKey = this.mapMaker.currentNoteKey || "note";
        const storageNote = this.mapMaker.notes[this.textareaOwnerKey || noteKey] || note;
        storageNote.textareas ??= {};
        textareas.forEach((textarea, index) => {
            textarea.classList.add("note-display-textarea");
            const listItem = textarea.closest("li");
            if (listItem) {
                textarea.classList.add("note-display-textarea-inline");
                listItem.classList.add("note-display-list-item");
                if (listItem.closest("ul, ol")) {
                    listItem.classList.add("note-display-list-item-marked");
                }
            }
            textarea.rows = 1;
            const legacyKey = textarea.id || textarea.name || `textarea-${index + 1}`;
            const key = `${noteKey}-${index + 1}`;
            textarea.id = key;
            const savedValue = storageNote.textareas[key] ?? storageNote.textareas[legacyKey];

            if (savedValue !== undefined) {
                textarea.value = savedValue;
            }

            const resizeTextarea = () => {
                textarea.style.height = "auto";
                textarea.style.height = `${textarea.scrollHeight}px`;
            };

            textarea.dataset.noteTextareaKey = key;
            resizeTextarea();
            textarea.addEventListener("input", resizeTextarea);
            textarea.addEventListener("input", () => {
                storageNote.textareas[key] = textarea.value;
            });

            if (textarea.classList.contains("note-display-textarea-inline")) {
                textarea.addEventListener("keydown", event => {
                    if (event.key !== "Enter") return;

                    const value = this.evaluateInlineMath(textarea.value);
                    if (value === textarea.value) return;

                    event.preventDefault();
                    textarea.value = value;
                    textarea.dispatchEvent(new Event("input", { bubbles: true }));
                });
            }
        });
    }

    /**
     * Converts note layout tags into styled display elements.
     *
     * @param {HTMLElement} container
     */
    parseNoteLayoutTags(container) {
        container.querySelectorAll("bhr").forEach(boldRule => {
            const rule = document.createElement("hr");
            rule.classList.add("note-bold-hr");
            boldRule.replaceWith(rule);
        });

        container.querySelectorAll("space").forEach(spaceTag => {
            const space = document.createElement("span");
            space.classList.add("note-space");
            space.setAttribute("aria-hidden", "true");
            spaceTag.replaceWith(space);
        });
    }

    /**
     * Adds a roll control to tables marked with the roll property.
     *
     * The first cell in each row contains an inclusive range such as
     * "1,5", "13", or "15-20"; the second cell contains the effect.
     *
     * @param {HTMLElement} container
     * @param {Object<string, number>} values
     */
    parseRollTables(container, values = {}) {
        container.querySelectorAll("table[roll], table[data-roll]").forEach(table => {
            const entries = [];
            table.querySelectorAll("tr").forEach(row => {
                const cells = row.querySelectorAll(":scope > th, :scope > td");
                if (cells.length < 2) return;

                const range = this.parseRollTableRange(cells[0].textContent);
                if (!range) return;

                entries.push({
                    min: range.min,
                    max: range.max,
                    effect: cells[1].cloneNode(true)
                });
            });

            if (!entries.length) {
                console.error("Roll tables require rows with ranges and an effect cell.", table);
                return;
            }

            const min = Math.min(...entries.map(entry => entry.min));
            const max = Math.max(...entries.map(entry => entry.max));
            const controls = document.createElement("div");
            controls.className = "note-roll-table-controls";

            const button = document.createElement("button");
            button.type = "button";
            button.className = "note-roll-table-button";
            button.textContent = `Roll (${min}-${max})`;

            const result = document.createElement("output");
            result.className = "note-roll-table-result";
            result.setAttribute("aria-live", "polite");
            result.textContent = "Roll to see an effect.";

            button.addEventListener("click", () => {
                const roll = Math.floor(Math.random() * (max - min + 1)) + min;
                const entry = entries.find(option => roll >= option.min && roll <= option.max);

                result.replaceChildren();
                if (!entry) {
                    controls.classList.remove("note-roll-table-controls-inline");
                    result.textContent = `Rolled ${roll}: no effect found.`;
                    return;
                }

                result.append(`Rolled ${roll}: `, entry.effect.cloneNode(true));
                const displayedText = result.textContent.replace(/\s+/g, " ").trim();
                const isInline = displayedText.length <= 30;
                controls.classList.toggle(
                    "note-roll-table-controls-inline",
                    isInline
                );
                if (!isInline) {
                    result.replaceChildren();
                    result.append(`Rolled ${roll}: `);

                    const hint = document.createElement("span");
                    hint.className = "note-roll-table-effect-hint";
                    hint.innerHTML = '<span style="color: #af8b74;">- [Hover to see effect]</span>';

                    const effect = document.createElement("span");
                    effect.className = "note-roll-table-effect";
                    effect.appendChild(entry.effect.cloneNode(true));
                    result.append(hint, effect);
                }
                this.parseRandomTags(result, values);
                this.parseDiceExpressions(result, values);
            });

            controls.append(button, result);
            table.insertAdjacentElement("afterend", controls);
        });
    }

    /**
     * Parses an inclusive roll range. Brackets are accepted for compatibility
     * with older example syntax but are not required.
     *
     * @param {string} text
     * @returns {{min: number, max: number}|null}
     */
    parseRollTableRange(text) {
        const normalized = text.trim().replace(/^\[\s*|\s*\]$/g, "");
        const match = normalized.match(/^(\d+)\s*(?:,\s*|\-\s*)(\d+)$/);
        if (match) {
            const first = Number(match[1]);
            const second = Number(match[2]);
            return {
                min: Math.min(first, second),
                max: Math.max(first, second)
            };
        }

        const single = normalized.match(/^(\d+)$/);
        if (!single) return null;

        const value = Number(single[1]);
        return { min: value, max: value };
    }

    /**
     * Resolves arithmetic modifiers such as "10 (+5)" in inline note fields.
     *
     * @param {string} text
     * @returns {string}
     */
    evaluateInlineMath(text) {
        const modifierPattern = /(\-?\d+(?:\.\d+)?)\s*\(\s*([+\-*/])\s*(\d+(?:\.\d+)?)\s*\)/g;
        let result = text;

        for (let pass = 0; pass < 100; pass++) {
            let changed = false;

            result = result.replace(modifierPattern, (match, base, operator, value) => {
                try {
                    const replacement = String(
                        this.diceRoller.evaluateArithmetic(`${base}${operator}${value}`)
                    );
                    changed = replacement !== match;
                    return replacement;
                } catch {
                    return match;
                }
            });

            if (!changed) break;
        }

        return result;
    }

    /**
     * Converts local value tags into text with a note-local tooltip.
     *
     * @param {HTMLElement} container
     */
    parseValueTags(container) {
        const values = {};

        container.querySelectorAll("value").forEach(valueTag => {
            const separator = valueTag.textContent.indexOf(":");
            if (separator === -1) return;

            const name = valueTag.textContent.slice(0, separator).trim();
            const value = valueTag.textContent.slice(separator + 1).trim();
            if (!name || !value) return;
            if (/^[+-]?\d+(?:\.\d+)?$/.test(value)) {
                values[name] = Number(value);
            }

            const valueSpan = document.createElement("span");
            valueSpan.textContent = name;
            addTooltip(valueSpan, value);
            valueTag.replaceWith(valueSpan);
        });

        return values;
    }

    /**
     * Converts local keyword declarations and returns their numeric values.
     *
     * @param {HTMLElement} container
     */
    parseLocalKeywordTags(container) {
        const localKeywords = [];
        const values = {};

        container.querySelectorAll("keyword").forEach(keywordTag => {
            const separator = keywordTag.textContent.indexOf(":");
            if (separator === -1) return;

            const name = keywordTag.textContent.slice(0, separator).trim();
            const tooltip = keywordTag.textContent.slice(separator + 1).trim();
            if (!name || !tooltip) return;
            if (/^[+-]?\d+(?:\.\d+)?$/.test(tooltip)) {
                values[name] = Number(tooltip);
            }

            localKeywords.push({ name, tooltip });

            const keywordSpan = document.createElement("span");
            keywordSpan.textContent = name;
            addTooltip(keywordSpan, tooltip);
            keywordTag.replaceWith(keywordSpan);
        });

        return {
            values,
            declarations: localKeywords
        };
    }

    /**
     * Converts random tags into clickable values.
     * The first value is the initial display; the remaining values are choices.
     *
     * @param {HTMLElement} container
     */
    parseRandomTags(container, values = {}) {
        container.querySelectorAll("random").forEach(randomTag => {
            const tagValues = randomTag.textContent
                .split(",")
                .map(value => value.trim())
                .filter(Boolean);

            if (tagValues.length < 2) return;

            const defaultValue = tagValues[0];
            const rawOptions = tagValues.slice(1);
            const weightedOptions = rawOptions.map(option => {
                const match = option.match(/^([+]?(?:\d+(?:\.\d*)?|\.\d+))\s*:\s*(.+)$/);

                if (!match) return null;

                return {
                    weight: Number(match[1]),
                    value: match[2].trim()
                };
            });
            const useWeights = weightedOptions.every(option => option !== null) &&
                weightedOptions.some(option => option.weight > 0) &&
                weightedOptions.every(option => option.weight >= 0 && option.value);
            const options = useWeights
                ? weightedOptions
                : rawOptions.map(value => ({ value }));
            const optionLabel = option => useWeights
                ? `${option.weight}:${option.value}`
                : option.value;
            const selectOption = () => {
                if (!useWeights) {
                    return options[Math.floor(Math.random() * options.length)].value;
                }

                const totalWeight = options.reduce(
                    (total, option) => total + option.weight,
                    0
                );
                let roll = Math.random() * totalWeight;

                for (const option of options) {
                    roll -= option.weight;
                    if (roll < 0) return option.value;
                }

                return options.at(-1).value;
            };
            const randomSpan = document.createElement("span");
            randomSpan.dataset.randomTag = "";
            randomSpan.textContent = defaultValue;
            randomSpan.style.cursor = "pointer";
            addTooltip(randomSpan, `Options: ${options.map(optionLabel).join(", ")}`);
            randomSpan.addEventListener("click", event => {
                event.stopPropagation();
                randomSpan.textContent = selectOption();
                if (event.shiftKey) this.parseDiceExpressions(randomSpan, values);
                });

            randomTag.replaceWith(randomSpan);
        });
    }

    /**
     * Finds dice expressions in a note and makes them clickable.
     *
     * @param {HTMLElement} noteText
     */
    parseDiceExpressions(noteText, values = {}) {
        const walker = document.createTreeWalker(
            noteText,
            NodeFilter.SHOW_TEXT
        );

        const textNodes = [];

        while (walker.nextNode()) {
            const node = walker.currentNode;

            if (node.parentElement?.closest("textarea, [data-dice-expression]")) continue;
            textNodes.push(node);
        }

        for (const textNode of textNodes) {
            this.parseDiceTextNode(textNode, values);
        }
    }

	/**
	 * Converts dice expressions in a text node into clickable spans.
	 *
	 * @param {Text} textNode
	 */
    parseDiceTextNode(textNode, values = {}) {
		const dicePattern = /\[([^\]]+)\]/g;
		const text = textNode.nodeValue;
            const isRandomDice = Boolean(
                textNode.parentElement?.closest("[data-random-tag]")
            );

		if (!dicePattern.test(text)) {
			dicePattern.lastIndex = 0;
			return;
		}

		dicePattern.lastIndex = 0;

		const fragment = document.createDocumentFragment();
		let lastIndex = 0;
		let match;

		while ((match = dicePattern.exec(text)) !== null) {
			const expression = match[1].trim();

            if (!this.diceRollerExpressionIsValid(expression)) continue;

			fragment.appendChild(
				document.createTextNode(text.slice(lastIndex, match.index))
			);

			const diceSpan = document.createElement("span");
			diceSpan.dataset.diceExpression = expression;
			diceSpan.textContent = `[${this.formatDiceExpression(expression)}]`;
			diceSpan.style.cursor = "pointer";

            addTooltip(
                diceSpan,
                isRandomDice ? "Shift-click to roll" : "Click to roll"
            );

			diceSpan.addEventListener("click", event => {
                if (isRandomDice && !event.shiftKey) return;
                event.stopPropagation();
                this.rollNoteDice(diceSpan, expression, values);
			});

			fragment.appendChild(diceSpan);
			lastIndex = match.index + match[0].length;
		}

		if (lastIndex === 0) return;

		fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
		textNode.replaceWith(fragment);
	}

	/**
	 * Formats dice syntax for display without changing the source expression.
	 *
	 * @param {string} expression
	 * @returns {string}
	 */
	formatDiceExpression(expression) {
		return expression
			.replace(/\(\s*([+\-*/])\s*(\d+(?:\.\d+)?)\s*\)/g, "$1$2")
			.replace(
				/\(\s*(advantage|disadvantage|adv|dis|adv-all|dis-all)\s*\)/gi,
				"$1"
			)
			.replace(
				/\(\s*(advantage|disadvantage|adv|dis|adv-all|dis-all)\s+([+\-*/])\s*(\d+(?:\.\d+)?)\s*\)/gi,
				"$1 $2$3"
			);
	}

    /**
     * Checks whether text contains a dice expression.
     *
     * @param {string} expression
     * @returns {boolean}
     */
    diceRollerExpressionIsValid(expression) {
        return /\b\d*d\d+\b/i.test(expression);
    }

    /**
     * Rolls a dice expression from a note.
     *
     * @param {HTMLElement} span
     * @param {string} expression
     */
    rollNoteDice(span, expression, values = {}) {
        try {
            const result = this.diceRoller.roll(expression, values);
            const displayExpression = this.formatDiceExpression(expression);

            removeTooltip(span);
            addTooltip(span, result.breakdown);

            span.innerHTML = "";

            const expressionSpan = document.createElement("span");
            expressionSpan.textContent = `[${displayExpression}]`;

            const resultSpan = document.createElement("span");
            resultSpan.dataset.diceResult = "";
            resultSpan.textContent = ` → ${result.total}`;
            resultSpan.style.cursor = "pointer";

            resultSpan.addEventListener("click", event => {
                event.stopPropagation();
                this.hideDiceResult(span, expression);
            });

            span.appendChild(expressionSpan);
            span.appendChild(resultSpan);
        } catch (error) {
            console.error("Failed to roll dice expression:", expression, error);

            removeTooltip(span);
            addTooltip(span, error.message);

            span.innerHTML = "";

            const expressionSpan = document.createElement("span");
            expressionSpan.textContent = `[${this.formatDiceExpression(expression)}]`;

            const resultSpan = document.createElement("span");
            resultSpan.dataset.diceResult = "";
            resultSpan.textContent = " → Error";

            span.appendChild(expressionSpan);
            span.appendChild(resultSpan);
        }
    }

    /**
     * Hides a dice roll result and restores the normal expression display.
     *
     * @param {HTMLElement} span
     * @param {string} expression
     */
    hideDiceResult(span, expression) {
        removeTooltip(span);
        addTooltip(span, "Click to roll");

        span.innerHTML = "";
        span.textContent = `[${this.formatDiceExpression(expression)}]`;
    }
    
    /**
     * Finds text inside a note and replaces it with spans.
     *
     * @param {HTMLElement} container - The element containing the note text.
     * @param {string} searchText - The text to find.
     * @param {Function} setupSpan - Configures each generated span.
     */
    linkNoteText(container, searchText, setupSpan) {
        if (!searchText) return;

        const isWordCharacter = character => {
            if (!character) return false;
            return /[\p{L}\p{N}_]/u.test(character);
        };

        const walker = document.createTreeWalker(
            container,
            NodeFilter.SHOW_TEXT
        );

        const textNodes = [];

        while (walker.nextNode()) {
            if (walker.currentNode.parentElement.closest("textarea, span")) continue;
            textNodes.push(walker.currentNode);
        }

        for (const textNode of textNodes) {
            const text = textNode.nodeValue;
            const matches = [];
            let searchStart = 0;

            while (searchStart < text.length) {
                const index = text.indexOf(searchText, searchStart);

                if (index === -1) break;

                const before = text[index - 1];
                const after = text[index + searchText.length];

                const validStart = !isWordCharacter(before);
                const validEnd = !isWordCharacter(after);

                if (validStart && validEnd) {
                    matches.push({
                        start: index,
                        end: index + searchText.length
                    });
                }

                searchStart = index + searchText.length;
            }

            if (!matches.length) continue;

            const fragment = document.createDocumentFragment();
            let position = 0;

            for (const match of matches) {
                if (match.start > position) {
                    fragment.appendChild(
                        document.createTextNode(text.slice(position, match.start))
                    );
                }

                const span = document.createElement("span");
                span.textContent = text.slice(match.start, match.end);
                setupSpan(span);

                fragment.appendChild(span);
                position = match.end;
            }

            if (position < text.length) {
                fragment.appendChild(
                    document.createTextNode(text.slice(position))
                );
            }

            textNode.replaceWith(fragment);
        }
    }

    generateCatagories(...openCatagories){
        // if not in note browser, return
        const noteBrowser = document.getElementById("note-browser-main");
        const section = document.getElementById("noteBrowser");
        if (section.classList.contains("hide")) return;
        // clear the existing catagories
        const catagories = noteBrowser.querySelectorAll("details");
        catagories.forEach(catagory => {
            catagory.remove();
        });
        // remove the hr's
        const hrs = noteBrowser.querySelectorAll("hr");
        hrs.forEach(hr => {
            hr.remove();
        });
        function addHr(parent){
            const hr = document.createElement("hr");
            hr.style.margin = "0";
            hr.style.width = "50%";
            // center
            hr.style.marginLeft = "auto";
            hr.style.marginRight = "auto";
            parent.appendChild(hr);
        }
        // global
        function createStandardCatagory(title, prefix){
            const details = document.createElement("details");
            if (openCatagories.includes(title)) {
                details.setAttribute("open", "");
            }
            details.id = title;
            const summary = document.createElement("summary");
            summary.textContent = `${title} notes`;
            details.appendChild(summary);
            const hr = document.createElement("hr");
            hr.style.margin = "0.5rem 0";
            details.appendChild(hr);
            const fieldset = document.createElement("fieldset");
            fieldset.id = `note-browser-${prefix}-notes`;
            fieldset.classList.add("plain");
            details.appendChild(fieldset);
            
            let count = 0;
            for (const key in this.mapMaker.notes) {
                if (key.startsWith(prefix)) {
                    count++;
                    const note = this.mapMaker.notes[key];
                    if (this.isIgnoredNote(note)) continue;
                    const button = document.createElement("button");
                    button.classList.add("nav-note");
                    button.textContent = key.replace(prefix, "");
                    this.markIgnoredNoteButton(button, note);
                    // set the button's background color to the note's color
                    if (note.color) {
                        button.style.backgroundColor = note.color;
                    } else {
                        button.style.backgroundColor = "#cba778"; // default color
                    }
                    button.addEventListener("click", () => {
                        this.goto(key);
                    });
                    fieldset.appendChild(button);
                }
            }
            // add a text input for the note title, hidden by default
            const noteTitleInput = document.createElement("textarea");
            noteTitleInput.id = "note-browser-title-input";
            noteTitleInput.placeholder = "Enter note title...";
            noteTitleInput.classList.add("note-title", "hide");
            noteTitleInput.addEventListener("blur", () => {
                // if the input is empty, hide it and show the add button again
                if (noteTitleInput.value.trim() === "") {
                    noteTitleInput.classList.add("hide");
                    const addButton = document.getElementById(`note-browser-${prefix}-add`);
                    addButton.classList.remove("hide");
                    return;
                }
                // create a new global note with the title as the key
                const key = `${prefix}` + noteTitleInput.value.trim();
                this.mapMaker.notes[key] = {
                    "color": "#ff000033", // default color
                    "text": ""
                };
                this.goto(key);
                // hide the input and show the add button again
                noteTitleInput.classList.add("hide");
                const addButton = document.getElementById(`note-browser-${prefix}-add`);
                addButton.classList.remove("hide");
                // clear the input
                noteTitleInput.value = "";
                // regenerate the categories to show the new note
                this.generateCatagories();
            });
            // add an event listener for the enter key to blur the input
            noteTitleInput.addEventListener("keydown", (event) => {
                if (event.key === "Enter") {
                    event.preventDefault();
                    noteTitleInput.blur();
                }
            });
            
            details.appendChild(noteTitleInput);
            if (count > 0) {
                const bottomHr = document.createElement("hr");
                bottomHr.style.margin = "0.5rem 0";
                details.appendChild(bottomHr);
            }
            // add a button to add a new global note
            const addButton = document.createElement("button");
            addButton.id = `note-browser-${prefix}-add`;
            addButton.classList.add("nav-add");
            addTooltip(addButton, "Add a global note");
            addButton.textContent = "Add note";
            addButton.addEventListener("click", () => {
                // hide this button and show the note title input
                addButton.classList.add("hide");
                noteTitleInput.classList.remove("hide");
                noteTitleInput.focus();
            });
            details.appendChild(addButton);

            // append the globalDetails to the noteBrowser
            noteBrowser.appendChild(details);
        }

        // keywords
        function createKeywordsSection() {
            const keywordsDetails = document.createElement("details");
            keywordsDetails.open = openCatagories.includes("Keywords");
            keywordsDetails.id = "Keywords";
            const keywordsSummary = document.createElement("summary");
            keywordsSummary.textContent = "Keywords";
            // add a tooltip to the summary
            addTooltip(keywordsSummary, "Color words in notes and add hover-tooltips");
            keywordsDetails.appendChild(keywordsSummary);
            const keywordsFieldset = document.createElement("fieldset");
            keywordsFieldset.id = "note-browser-keywords";
            keywordsFieldset.classList.add("one-column");
            keywordsFieldset.classList.add("plain");
            keywordsDetails.appendChild(keywordsFieldset);
            const hr = document.createElement("hr");
            hr.style.margin = "0.5rem 0";
            keywordsDetails.appendChild(hr);
            
            // display all keywords in this.mapMaker.notes["keywords"]
            for (const keyword of this.mapMaker.notes["keywords"]) {

                // base button that will toggle a feildset 
                const keywordButton = document.createElement("button");
                keywordButton.textContent = keyword.text;
                keywordButton.style.setProperty("color", "#332416", "important");
                keywordButton.style.marginTop = "0.5rem";
                // add a tooltip to the button
                addTooltip(keywordButton, keyword.tooltip);
                    
                // make the button's background color the keyword's color
                keywordButton.style.backgroundColor = keyword.color;
                // if the background color is too dark, make the text white, otherwise make it black
                const rgb = getRGB(keyword.color);
                if (rgb) {
                    const [r, g, b] = rgb;
                    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
                    if (luminance < 0.5) {
                        keywordButton.style.setProperty("color", "#ffffff", "important");
                    } else {
                        keywordButton.style.setProperty("color", "#332416", "important");
                    }
                }

                // copy keyword on click, open/close
                keywordButton.style.width = "100%";
                keywordsDetails.appendChild(keywordButton);

                const keywordFieldset = document.createElement("fieldset");
                keywordFieldset.id = `browse-keyword-${keyword.id}-fieldset`;
                keywordFieldset.classList.add("keyword-grid");
                keywordFieldset.classList.add("hide");
                keywordFieldset.classList.add("plain");

                // first pure copy button
                const copyButton = document.createElement("button");
                copyButton.textContent = "Copy";
                copyButton.style.setProperty("grid-area", "copy");
                copyButton.addEventListener("click", () => {
                    navigator.clipboard.writeText(keyword.text);
                    // change the button text to "Copied!" for 1 second, then change it back
                    if (copyButton.textContent !== "Copied!") {
                        copyButton.textContent = "Copied!";
                        setTimeout(() => {
                            copyButton.textContent = "Copy";
                        }, 500);
                    }
                });
                keywordFieldset.appendChild(copyButton);

                const text = document.createElement("button");
                text.style.setProperty("grid-area", "name");
                text.textContent = keyword.text;
                text.style.setProperty("color", "#332416", "important");
                text.style.setProperty("background-color", "#f3e6cf", "important");
                text.style.color = keyword.color;
                const nameTextArea = document.createElement("textarea");
                text.addEventListener("click", () => {
                    text.classList.add("hide");
                    nameTextArea.classList.remove("hide");
                    nameTextArea.style.display = "block";
                    nameTextArea.focus();
                });
                nameTextArea.style.setProperty("grid-area", "name");
                nameTextArea.value = keyword.text;
                nameTextArea.classList.add("note-title");
                nameTextArea.classList.add("nameArea");
                nameTextArea.classList.add("hide");
                nameTextArea.addEventListener("input", () => {
                    keyword.text = nameTextArea.value;
                    text.textContent = nameTextArea.value;
                });
                nameTextArea.addEventListener("blur", () => {
                    nameTextArea.classList.add("hide");
                    text.classList.remove("hide");
                });
                nameTextArea.addEventListener("keydown", (event) => {
                    if (event.key === "Enter") {
                        event.preventDefault();
                        nameTextArea.blur();
                    }
                });
                keywordFieldset.appendChild(text);
                keywordFieldset.appendChild(nameTextArea);
                const [color, loadHandle] = createColorSlider(keywordFieldset, (newColor) => {
                    keyword.color = newColor;
                    text.style.color = newColor;
                    keywordButton.style.backgroundColor = newColor;
                }, false, keyword.color, undefined, undefined, false, true);
                color.style.setProperty("grid-area", "color");
                keywordFieldset.appendChild(color);
                const tooltip = document.createElement("textarea");
                tooltip.style.setProperty("grid-area", "tooltip");
                tooltip.value = keyword.tooltip;
                tooltip.classList.add("note-title")
                tooltip.addEventListener("input", () => {
                    keyword.tooltip = tooltip.value;
                });
                tooltip.addEventListener("blur", () => {
                    // update the tooltip on the keywordButton
                    const keywordButton = document.querySelector(`#note-browser-keywords button[tooltip="${keyword.tooltip}"]`);
                    if (keywordButton) {
                        addTooltip(keywordButton, keyword.tooltip);
                    }
                });
                tooltip.addEventListener("keydown", (event) => {
                    if (event.key === "Enter") {
                        event.preventDefault();
                        tooltip.blur();
                    }
                });
                keywordFieldset.appendChild(tooltip);
                // append the keywordFieldset to the keywordsDetails
                keywordsDetails.appendChild(keywordFieldset);

                // add a delete button to the keywordFieldset
                const deleteButton = document.createElement("button");
                deleteButton.textContent = "Delete";
                deleteButton.style.setProperty("grid-area", "delete");
                deleteButton.addEventListener("click", () => {
                    // remove the keyword from this.mapMaker.notes["keywords"]
                    const index = this.mapMaker.notes["keywords"].indexOf(keyword);
                    if (index > -1) {
                        this.mapMaker.notes["keywords"].splice(index, 1);
                    }
                    // regenerate the catagories to show the updated list
                    this.generateCatagories(...getOpenCatagories());
                });
                keywordFieldset.appendChild(deleteButton);

                keywordButton.addEventListener("click", () => {
                    const keywordFieldset = document.getElementById(`browse-keyword-${keyword.id}-fieldset`);
                    if (keywordFieldset.classList.contains("hide")) {
                        keywordFieldset.classList.remove("hide");
                        keywordButton.classList.add("keyword-button-open");
                        keywordButton.textContent = "Close";
                        removeTooltip(keywordButton);
                        keywordButton.style.setProperty("color", "#332416", "important");
                        // update color handle
                        loadHandle(keyword.color, false, false); 
                        
                    } else {
                        keywordFieldset.classList.add("hide");
                        keywordButton.classList.remove("keyword-button-open");
                        keywordButton.textContent = keyword.text;
                        addTooltip(keywordButton, keyword.tooltip);
                        const rgb = getRGB(keyword.color);
                        if (rgb) {
                            const [r, g, b] = rgb;
                            const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
                            if (luminance < 0.5) {
                                keywordButton.style.setProperty("color", "#ffffff", "important");
                            } else {
                                keywordButton.style.setProperty("color", "#332416", "important");
                            }
                        }
                    }
                });
                // add a button to go to that note in the note browser, if the keyword has a goto property
                const gotoButton = document.createElement("button");
                gotoButton.textContent = "Go to?";
                gotoButton.style.setProperty("grid-area", "goto-name");
                gotoButton.style.gridArea = "goto-name";
                gotoButton.addEventListener("click", () => {
                    if (keyword.goto) {
                        this.goto(keyword.goto);
                    }
                });
                keywordFieldset.appendChild(gotoButton);
                // add a 'goto' textArea to the keywordFieldset
                const gotoTextArea = document.createElement("textarea");
                gotoTextArea.style.setProperty("grid-area", "goto");
                gotoTextArea.placeholder = "Go here on click...";
                gotoTextArea.style.gridArea = "goto";
                gotoTextArea.value = keyword.goto || "";
                gotoTextArea.classList.add("note-title");
                gotoTextArea.addEventListener("input", () => {
                    // update keyword.goto
                    keyword.goto = gotoTextArea.value;
                });
                gotoTextArea.addEventListener("blur", () => {
                    // if the gotoTextArea is empty, remove the goto property from the keyword
                    if (gotoTextArea.value.trim() === "") {
                        delete keyword.goto;
                    }
                });
                gotoTextArea.addEventListener("keydown", (event) => {
                    if (event.key === "Enter") {
                        event.preventDefault();
                        gotoTextArea.blur();
                    }
                });
                keywordFieldset.appendChild(gotoTextArea);
            }
            // add a hr
            if (this.mapMaker.notes["keywords"].length > 0) {
                const bottomHr = document.createElement("hr");
                bottomHr.style.margin = "0.5rem 0";
                keywordsDetails.appendChild(bottomHr);
            }

            // add a button to add a new keyword
            const addKeywordButton = document.createElement("button");
            addKeywordButton.id = "note-browser-keywords-add";
            addKeywordButton.classList.add("nav-add");
            addTooltip(addKeywordButton, "Add a keyword");
            addKeywordButton.textContent = "Add keyword";
            addKeywordButton.addEventListener("click", () => {
                // create a new keyword with default values
                const newKeyword = {
                    id: Date.now(),
                    text: "New Keyword",
                    color: "#000000",
                    tooltip: "Tooltip"
                };
                this.mapMaker.notes["keywords"].push(newKeyword);
                // regenerate the catagories to show the new keyword
                this.generateCatagories(...getOpenCatagories());
            });
            keywordsDetails.appendChild(addKeywordButton);
            // append the keywordsDetails to the noteBrowser
            noteBrowser.appendChild(keywordsDetails);
        }

        function createTemplatesSection() {
            this.mapMaker.notes.templates ??= [];
            const templatesDetails = document.createElement("details");
            if (openCatagories.includes("Templates")) {
                templatesDetails.setAttribute("open", "");
            }
            templatesDetails.id = "Templates";

            const templatesSummary = document.createElement("summary");
            templatesSummary.textContent = "Templates";
            templatesDetails.appendChild(templatesSummary);

            const hr = document.createElement("hr");
            hr.style.margin = "0.5rem 0";
            templatesDetails.appendChild(hr);

            const templatesFieldset = document.createElement("fieldset");
            templatesFieldset.id = "note-browser-templates";
            templatesFieldset.classList.add("one-column", "plain");

            const copyTemplate = async (template, copyButton) => {
                try {
                    await navigator.clipboard.writeText(template.html);
                } catch {
                    const copyInput = document.createElement("textarea");
                    copyInput.value = template.html;
                    copyInput.style.position = "fixed";
                    copyInput.style.opacity = "0";
                    document.body.appendChild(copyInput);
                    copyInput.select();
                    document.execCommand("copy");
                    copyInput.remove();
                }

                copyButton.textContent = "Copied!";
                setTimeout(() => {
                    copyButton.textContent = `Copy ${template.name}`;
                }, 1200);
            };

            const appendTemplate = (template, removable, templateIndex) => {
                const actionRow = document.createElement("div");
                actionRow.classList.add("template-action-row");

                const copyButton = document.createElement("button");
                copyButton.classList.add("nav-note");
                copyButton.textContent = `Copy ${template.name}`;
                copyButton.addEventListener("click", () => copyTemplate(template, copyButton));
                actionRow.appendChild(copyButton);

                if (removable) {
                    const editButton = document.createElement("button");
                    editButton.classList.add("template-edit");
                    editButton.textContent = "Edit";
                    editButton.addEventListener("click", () => {
                        this.editTemplate(templateIndex);
                    });
                    actionRow.appendChild(editButton);

                    const removeButton = document.createElement("button");
                    removeButton.classList.add("template-remove");
                    removeButton.textContent = "Remove";
                    removeButton.addEventListener("click", () => {
                        this.mapMaker.notes.templates.splice(templateIndex, 1);
                        this.generateCatagories("Templates");
                    });
                    actionRow.appendChild(removeButton);
                }

                templatesFieldset.appendChild(actionRow);
            };

            NOTE_TEMPLATES.forEach(template => {
                appendTemplate(template, false);
            });
            this.mapMaker.notes.templates.forEach((template, index) => {
                appendTemplate(template, true, index);
            });

            templatesDetails.appendChild(templatesFieldset);

            const templateName = document.createElement("textarea");
            templateName.classList.add("note-title", "hide");
            templateName.placeholder = "Template name...";
            templateName.rows = 1;

            const templateHtml = document.createElement("textarea");
            templateHtml.classList.add("note-title", "hide");
            templateHtml.placeholder = "Template HTML...";
            templateHtml.rows = 5;

            const saveTemplateButton = document.createElement("button");
            saveTemplateButton.classList.add("nav-add", "hide");
            saveTemplateButton.textContent = "Save template";
            saveTemplateButton.addEventListener("click", () => {
                const name = templateName.value.trim();
                const html = templateHtml.value;
                if (!name || !html.trim()) return;

                this.mapMaker.notes.templates.push({ name, html });
                this.generateCatagories("Templates");
            });

            const cancelTemplateButton = document.createElement("button");
            cancelTemplateButton.classList.add("nav-add", "hide");
            cancelTemplateButton.textContent = "Cancel";
            cancelTemplateButton.addEventListener("click", () => {
                templateName.value = "";
                templateHtml.value = "";
                templateName.classList.add("hide");
                templateHtml.classList.add("hide");
                saveTemplateButton.classList.add("hide");
                cancelTemplateButton.classList.add("hide");
                addTemplateButton.classList.remove("hide");
            });

            const addTemplateButton = document.createElement("button");
            addTemplateButton.classList.add("nav-add");
            addTemplateButton.textContent = "Add template";
            addTemplateButton.addEventListener("click", () => {
                addTemplateButton.classList.add("hide");
                templateName.classList.remove("hide");
                templateHtml.classList.remove("hide");
                saveTemplateButton.classList.remove("hide");
                cancelTemplateButton.classList.remove("hide");
                templateName.focus();
            });

            templatesDetails.appendChild(templateName);
            templatesDetails.appendChild(templateHtml);
            templatesDetails.appendChild(saveTemplateButton);
            templatesDetails.appendChild(cancelTemplateButton);
            templatesDetails.appendChild(addTemplateButton);
            noteBrowser.appendChild(templatesDetails);
        }

        function getMarkerNotesSection() {
            const markersDetails = document.createElement("details");
            markersDetails.open = openCatagories.includes("Markers");
            markersDetails.id = "Markers";
            const markersSummary = document.createElement("summary");
            markersSummary.textContent = "Markers";
            addTooltip(markersSummary, "Named map markers with notes and teleport locations");
            markersDetails.appendChild(markersSummary);

            const markersFieldset = document.createElement("fieldset");
            markersFieldset.id = "note-browser-markers";
            markersFieldset.classList.add("one-column", "plain");
            markersDetails.appendChild(markersFieldset);
            const elements = {}
            for (const marker of this.mapMaker.markers) {
                const key = marker.note;
                const note = this.mapMaker.notes[key] ||= {
                    text: "Marker",
                    color: marker.color || "#ffff00cc"
                };
                if (this.isIgnoredNote(note)) continue;
                const createMarkerPreview = () => {
                    const canvas = document.createElement("canvas");
                    canvas.width = 48;
                    canvas.height = 48;
                    canvas.style.width = "48px";
                    canvas.style.height = "48px";
                    canvas.style.justifySelf = "center";
                    canvas.style.alignSelf = "center";
                    canvas.style.backgroundColor = "#cba778";
                    const previewContext = canvas.getContext("2d");
                    previewContext.fillStyle = note.color || marker.color || "#ffff00cc";
                    previewContext.beginPath();
                    previewContext.moveTo(24, 4);
                    previewContext.lineTo(44, 24);
                    previewContext.lineTo(24, 44);
                    previewContext.lineTo(4, 24);
                    previewContext.closePath();
                    previewContext.fill();
                    previewContext.fillStyle = "rgba(0, 0, 0, 0.45)";
                    previewContext.beginPath();
                    previewContext.moveTo(24, 14);
                    previewContext.lineTo(34, 24);
                    previewContext.lineTo(24, 34);
                    previewContext.lineTo(14, 24);
                    previewContext.closePath();
                    previewContext.fill();
                    return canvas;
                };
                
                const markerButton = document.createElement("button");
                markerButton.style.width = "50%";
                markerButton.appendChild(createMarkerPreview());
                markerButton.style.marginTop = "0.5rem";
                markerButton.style.backgroundColor = "#cba778";
                // add marker name to button
                const markerName = document.createElement("span");
                markerName.textContent = note.text || "Marker";
                markerName.style.display = "block";
                markerName.style.fontSize = "0.8rem";
                markerName.style.fontWeight = "bold";
                markerName.style.textAlign = "center";
                markerButton.appendChild(markerName);
                this.markIgnoredNoteButton(markerButton, note);
                addTooltip(markerButton, note.text || "Marker");
                markersDetails.appendChild(markerButton);

                const markerFieldset = document.createElement("fieldset");
                markerFieldset.id = `browse-marker-${key}-fieldset`;
                markerFieldset.classList.add("keyword-grid", "hide", "plain");

                const teleportButton = document.createElement("button");
                teleportButton.textContent = "Teleport";
                teleportButton.style.gridArea = "copy";
                teleportButton.addEventListener("click", () => {
                    this.mapMaker.currentNoteKey = key;
                    const viewportWidth = this.mapMaker.canvas.width / this.mapMaker.dpi;
                    const viewportHeight = this.mapMaker.canvas.height / this.mapMaker.dpi;
                    this.mapMaker.camera.x = marker.x - viewportWidth / (2 * this.mapMaker.camera.zoom);
                    this.mapMaker.camera.y = marker.y - viewportHeight / (2 * this.mapMaker.camera.zoom);
                    clearTooltip();
                });
                markerFieldset.appendChild(teleportButton);

                let preview = createMarkerPreview();
                preview.style.gridArea = "name";
                markerFieldset.appendChild(preview);
                const nameTextArea = document.createElement("textarea");
                nameTextArea.value = note.text || "Marker";
                nameTextArea.placeholder = "Marker name...";
                nameTextArea.classList.add("note-title");
                nameTextArea.style.gridArea = "tooltip";
                nameTextArea.addEventListener("input", () => {
                    note.text = nameTextArea.value;
                    removeTooltip(markerButton);
                    addTooltip(markerButton, nameTextArea.value || "Marker");
                });
                markerFieldset.appendChild(nameTextArea);

                const [color, loadHandle] = createColorSlider(markerFieldset, (newColor) => {
                    note.color = newColor;
                    marker.color = newColor;
                    const updatedPreview = createMarkerPreview();
                    updatedPreview.style.gridArea = "name";
                    preview.replaceWith(updatedPreview);
                    preview = updatedPreview;
                    this.mapMaker.draw();
                }, false, note.color || marker.color, undefined, undefined, false, true);
                color.style.gridArea = "color";
                markerFieldset.appendChild(color);

                const gotoButton = document.createElement("button");
                gotoButton.textContent = "Go to?";
                gotoButton.style.gridArea = "goto-name";
                gotoButton.addEventListener("click", () => {
                    if (note.goto) this.gotoMarker(marker);
                });
                
                markerFieldset.appendChild(gotoButton);

                const gotoTextArea = document.createElement("textarea");
                gotoTextArea.value = note.goto || "";
                gotoTextArea.placeholder = "Go here on click...";
                gotoTextArea.classList.add("note-title");
                gotoTextArea.style.gridArea = "goto";
                gotoTextArea.addEventListener("input", () => {
                    note.goto = gotoTextArea.value;
                });
                gotoTextArea.addEventListener("blur", () => {
                    if (!gotoTextArea.value.trim()) delete note.goto;
                });
                markerFieldset.appendChild(gotoTextArea);

                const deleteButton = document.createElement("button");
                deleteButton.textContent = "Delete";
                deleteButton.style.gridArea = "delete";
                deleteButton.addEventListener("click", () => {
                    const index = this.mapMaker.markers.indexOf(marker);
                    if (index > -1) this.mapMaker.markers.splice(index, 1);
                    delete this.mapMaker.notes[key];
                    this.generateCatagories(...getOpenCatagories());
                });
                markerFieldset.appendChild(deleteButton);
                markersDetails.appendChild(markerFieldset);
                
                markerButton.addEventListener("click", () => {
                    if (markerFieldset.classList.contains("hide")) {
                        markerFieldset.classList.remove("hide");
                        // span 2 columns
                        const text = document.createTextNode("Close");
                        markerButton.replaceChildren(text);
                        markerButton.style.width = "100%";
                        removeTooltip(markerButton);
                        loadHandle(note.color || marker.color, false, false);
                    } else {
                        markerFieldset.classList.add("hide");
                        markerButton.replaceChildren(createMarkerPreview());
                        markerButton.style.width = "50%";
                        const markerName = document.createElement("span");
                        markerName.textContent = note.text || "Marker";
                        markerName.style.display = "block";
                        markerName.style.fontSize = "0.8rem";
                        markerName.style.fontWeight = "bold";
                        markerName.style.textAlign = "center";
                        markerButton.appendChild(markerName);
                        addTooltip(markerButton, note.text || "Marker");
                    }
                });
                // add button to elements with markers id
                // add the button to the elements object with the key as the marker id
                elements[marker.id] = markerButton;
            }
            this.cached_markers = elements;
            noteBrowser.appendChild(markersDetails);
        }

        function getGroupNotesSection() {
            const details = document.createElement("details");
            if (openCatagories.includes("Group Notes")) {
                details.setAttribute("open", "");
            }
            details.id = "Group Notes";
            const summary = document.createElement("summary");
            summary.textContent = "Group Notes";
            details.appendChild(summary);
            // add hr
            const hr = document.createElement("hr");
            hr.style.margin = "0.5rem 0";
            details.appendChild(hr);
            const fieldset = document.createElement("fieldset");
            fieldset.id = "note-browser-group-notes";
            fieldset.classList.add("plain");
            details.appendChild(fieldset);
            // for each note in the format of "group_*", create a button in the fieldset
            for (const key in this.mapMaker.notes) {
                if (/^group_/.test(key)) {
                    const note = this.mapMaker.notes[key];
                    if (this.isIgnoredNote(note)) continue;
                    const button = document.createElement("button");
                    button.classList.add("nav-note");
                    button.textContent = key.replace("group_", "");
                    this.markIgnoredNoteButton(button, note);
                    // set the button's background color to the note's color
                    if (note.color) {
                        button.style.backgroundColor = note.color;
                    } else {
                        button.style.backgroundColor = "#cba778"; // default color
                    }
                    // change text color based on the background color's luminance
                    const rgb = getRGB(note.color);
                    if (rgb) {
                        const [r, g, b] = rgb;
                        const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
                        if (luminance < 0.5) {
                            button.style.setProperty("color", "#ffffff", "important");
                        } else {
                            button.style.setProperty("color", "#332416", "important");
                        }
                    }
                    button.addEventListener("click", () => {
                        this.goto(key);
                    });
                    fieldset.appendChild(button);
                }
            }
            noteBrowser.appendChild(details);
        }
        function getAnnotatedNotesSection() {
            const details = document.createElement("details");
            if (openCatagories.includes("annotations")) {
                details.setAttribute("open", "");
            }
            details.id = "Drawings";
            const summary = document.createElement("summary");
            summary.textContent = "Scribble notes";
            details.appendChild(summary);
            // add hr
            const hr = document.createElement("hr");
            hr.style.margin = "0.5rem 0";
            details.appendChild(hr);
            const fieldset = document.createElement("fieldset");
            fieldset.id = "note-browser-annotated-notes";
            fieldset.classList.add("plain");
            details.appendChild(fieldset);
            // for each note in the format of "annotation_*", create a button in the fieldset
            for (const annotation of this.mapMaker.annotations) {
                const key = annotation.key;
                const button = document.createElement("button");
                button.style.height = "5rem";
                button.classList.add("nav-note");

                const canvas = document.createElement("canvas");
                canvas.width = 50;
                canvas.height = 50;

                const ctx = canvas.getContext("2d");
                // fill with black
                ctx.fillStyle = "#000000";
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.strokeStyle = annotation.color || "#cba778";
                ctx.lineWidth = 2;
                ctx.lineCap = "round";
                ctx.lineJoin = "round";

                const width = Math.max(annotation.right - annotation.left, 1);
                const height = Math.max(annotation.bottom - annotation.top, 1);
                const scale = Math.min(46 / width, 46 / height);

                const offsetX = (50 - width * scale) / 2;
                const offsetY = (50 - height * scale) / 2;

                ctx.beginPath();

                for (let i = 0; i < annotation.points.length; i++) {
                    const point = annotation.points[i];
                    const x = (point.x - annotation.left) * scale + offsetX;
                    const y = (point.y - annotation.top) * scale + offsetY;

                    if (i === 0) {
                        ctx.moveTo(x, y);
                    } else {
                        ctx.lineTo(x, y);
                    }
                }

                ctx.stroke();
                button.style.backgroundColor = "#000000";
                button.style.backgroundImage = `url(${canvas.toDataURL()})`;
                button.style.backgroundSize = "contain";
                button.style.backgroundPosition = "center";
                button.style.backgroundRepeat = "no-repeat";

                const rgb = getRGB(annotation.color);

                if (rgb) {
                    const [r, g, b] = rgb;
                    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
                    button.style.setProperty(
                        "color",
                        luminance < 0.5 ? "#ffffff" : "#332416",
                        "important"
                    );
                }

                button.addEventListener("click", () => {
                    this.goto(key);
                });

                fieldset.appendChild(button);
            }
            noteBrowser.appendChild(details);
        }

        function createUploadSection(){
            const uploadDetails = document.createElement("details");
            if (openCatagories.includes("Upload")) {
                uploadDetails.setAttribute("open", "");
            }
            uploadDetails.  id = "Upload";
            const uploadSummary = document.createElement("summary");
            uploadSummary.textContent = "Internet";
            addTooltip(uploadSummary, "Upload notes to a server and share the link with others");
            uploadDetails.appendChild(uploadSummary);
            const uploadFieldset = document.createElement("fieldset");
            uploadFieldset.id = "note-browser-upload";
            uploadFieldset.classList.add("one-column", "plain");

            // upload id textarea
            if (!this.mapMaker.notes["_upload"]   || !this.mapMaker.notes["_upload"].id) {
                const uploadIdTextarea = document.createElement("textarea");
                uploadIdTextarea.id = "note-upload-id";
                uploadIdTextarea.placeholder = "Username/ID...";
                uploadIdTextarea.classList.add("note-title");
    
                // on blur, upload
                uploadIdTextarea.addEventListener("blur", () => {
                    const enteredId = uploadIdTextarea.value.trim();
                    if (!enteredId) return;

                    // stop ARC (convert to string, concatenate _upload)
                    const id = "_upload".concat(enteredId);
    
                    this.upload(uploadIdTextarea, id);
                });
                // enter blur
                uploadIdTextarea.addEventListener("keydown", (event) => {
                    if (event.key === "Enter") {
                        event.preventDefault();
                        uploadIdTextarea.blur();
                    }
                });
                uploadFieldset.appendChild(uploadIdTextarea);
            } else {
                // remove upload button
                const removeUploadButton = document.createElement("button");
                removeUploadButton.id = "note-remove-upload";
                removeUploadButton.textContent = "Remove Upload";
                removeUploadButton.addEventListener("click", () => {
                    this.removeUpload(removeUploadButton, this.mapMaker.notes["_upload"].id);
                });
                uploadFieldset.appendChild(removeUploadButton);


                // copy upload url button
                const copyUploadButton = document.createElement("button");
                copyUploadButton.id = "note-copy-upload";
                copyUploadButton.textContent = "Copy Upload URL";
                copyUploadButton.addEventListener("click", () => {
                    const uploadId = this.mapMaker.notes["_upload"].id;
                    const uploadUrl = `${window.location.origin}${window.location.pathname}?upload=${encodeURIComponent(uploadId)}`;
                    navigator.clipboard.writeText(uploadUrl);
                });
                uploadFieldset.appendChild(copyUploadButton);
            }
            const heading1 = document.createElement("h3");
            heading1.textContent = "Upload Notes";
            heading1.style.textAlign = "center";
            uploadDetails.appendChild(heading1);
            addHr(uploadDetails);
            uploadDetails.appendChild(uploadFieldset);
            
            const heading2 = document.createElement("h3");
            heading2.textContent = "Rooms";
            heading2.style.textAlign = "center";
            uploadDetails.appendChild(heading2);
            addHr(uploadDetails);


            // ok, webrtc time I think
            const roomsFieldset = document.createElement("fieldset");
            roomsFieldset.classList.add("one-column", "plain");
            roomsFieldset.id = "note-browser-rooms";
            const roomLog = document.createElement("pre");
            roomLog.id = "note-room-log";
            roomLog.title = "Click to copy room diagnostics";
            roomLog.setAttribute("aria-live", "polite");
            const logRoom = (message, error = false) => {
                const timestamp = new Date().toLocaleTimeString();
                roomLog.textContent += `[${timestamp}] ${message}\n`;
                roomLog.scrollTop = roomLog.scrollHeight;
                if (error) console.error(message);
            };
            roomLog.addEventListener("click", async () => {
                try {
                    if (navigator.clipboard?.writeText) {
                        await navigator.clipboard.writeText(roomLog.textContent);
                    } else {
                        const selection = window.getSelection();
                        const range = document.createRange();
                        range.selectNodeContents(roomLog);
                        selection.removeAllRanges();
                        selection.addRange(range);
                        document.execCommand("copy");
                        selection.removeAllRanges();
                    }
                    logRoom("Diagnostics copied to clipboard.");
                } catch (error) {
                    logRoom(`Could not copy diagnostics: ${error.message}`, true);
                }
            });
            this.mapMaker.firebase.onStatus(message => logRoom(message));
            window.addEventListener("error", event => {
                logRoom(`Browser error: ${event.message}`, true);
            });
            window.addEventListener("unhandledrejection", event => {
                const reason = event.reason instanceof Error
                    ? event.reason.message
                    : String(event.reason);
                logRoom(`Unhandled error: ${reason}`, true);
            });
            roomsFieldset.appendChild(roomLog);

            // username
            const usernameInput = document.createElement("textarea");
            usernameInput.placeholder = "Username...";
            usernameInput.classList.add("note-title");
            usernameInput.id = "note-username-input";
            roomsFieldset.appendChild(usernameInput);

            const roomsInput = document.createElement("textarea");
            roomsInput.classList.add("hide");
            roomsInput.placeholder = "Room ID...";
            roomsInput.classList.add("note-title");
            roomsInput.id = "note-rooms-input";

            roomsFieldset.appendChild(roomsInput);

            const hostRoomButton = document.createElement("button");
            hostRoomButton.textContent = "Host Room";
            hostRoomButton.id = "note-host-room";
            const joinRoomButton = document.createElement("button");
            joinRoomButton.textContent = "Join Room";
            joinRoomButton.id = "note-join-room";
            const syncRoomButton = document.createElement("button");
            syncRoomButton.textContent = "Sync";
            syncRoomButton.id = "note-sync-room";
            const deleteRoomButton = document.createElement("button");
            deleteRoomButton.textContent = "Delete Room";
            deleteRoomButton.id = "note-delete-room";
            const leaveRoomButton = document.createElement("button");
            leaveRoomButton.textContent = "Leave Room";
            leaveRoomButton.id = "note-leave-room";
            const roomButtons = [
                hostRoomButton,
                joinRoomButton,
                syncRoomButton,
                deleteRoomButton,
                leaveRoomButton
            ];
            roomButtons.forEach(button => {
                button.classList.add("hide", "room-control");
                roomsFieldset.appendChild(button);
            });

            const updateRoomControls = (state) => {
                roomButtons.forEach(button => button.classList.add("hide"));
                if (state === "ready") {
                    hostRoomButton.classList.remove("hide");
                    joinRoomButton.classList.remove("hide");
                } else if (state === "host") {
                    syncRoomButton.classList.remove("hide");
                    deleteRoomButton.classList.remove("hide");
                } else if (state === "guest") {
                    leaveRoomButton.classList.remove("hide");
                }
            };
            usernameInput.addEventListener("input", () => {
                const hasUsername = Boolean(usernameInput.value.trim());
                roomsInput.classList.toggle("hide", !hasUsername);
                if (hasUsername && !this.mapMaker.firebase.activeRoomKey) {
                    updateRoomControls("ready");
                }
            });

            const enterRoom = async (host) => {
                const roomId = roomsInput.value.trim();
                const username = usernameInput.value.trim();
                if (!roomId || !username) return;

                const firebase = this.mapMaker.firebase;
                const roomKey = `room_${roomId}`;
                const time = Date.now();
                try {
                    const existingRoomData = await firebase.load(roomKey);
                    if (host) {
                        if (existingRoomData) throw new Error("That room already exists.");
                        firebase.activeRoomKey = roomKey;
                        firebase.username = username;
                        firebase.isHost = true;
                        await firebase.helpers.set(firebase.roomRef(roomKey), {
                            lastTime: time,
                            host: username,
                            players: {
                                [username]: { lastTime: time, playerData: {} }
                            }
                        });
                        firebase.heartbeat();
                        firebase.listenForPlayers();
                        updateRoomControls("host");
                        logRoom(`Hosted room "${roomId}" as ${username}.`);
                    } else {
                        if (!existingRoomData) throw new Error("That room does not exist.");
                        if (username === existingRoomData.host) {
                            throw new Error("That username is already the host.");
                        }
                        if (existingRoomData.players?.[username]) {
                            throw new Error("That username is already in the room.");
                        }
                        firebase.activeRoomKey = roomKey;
                        firebase.username = username;
                        firebase.isHost = false;
                        firebase.hostUsername = existingRoomData.host;
                        await firebase.helpers.set(
                            firebase.roomDataRef(`players/${encodeURIComponent(username)}`),
                            { lastTime: time, playerData: {} }
                        );
                        firebase.heartbeat();
                        await firebase.startRTC(existingRoomData.host);
                        updateRoomControls("guest");
                        logRoom(`Joined room "${roomId}" as ${username}.`);
                    }
                    roomsInput.blur();
                } catch (error) {
                    logRoom(
                        `Failed to ${host ? "host" : "join"} room: ${error.message}`,
                        true
                    );
                }
            };

            hostRoomButton.addEventListener("click", () => enterRoom(true));
            joinRoomButton.addEventListener("click", () => enterRoom(false));
            syncRoomButton.addEventListener("click", async () => {
                try {
                    if (!this.mapMaker.serverManager) throw new Error("Sync is not ready.");
                    const changed = await this.mapMaker.serverManager.sync();
                    logRoom(changed ? "Sync sent over WebRTC." : "Nothing changed to sync.");
                } catch (error) {
                    logRoom(`Sync failed: ${error.message}`, true);
                }
            });
            deleteRoomButton.addEventListener("click", async () => {
                if (!this.mapMaker.firebase.isHost || !this.mapMaker.firebase.activeRoomKey) return;
                if (!confirm("Delete this room for everyone?")) return;
                try {
                    await this.mapMaker.firebase.remove(this.mapMaker.firebase.activeRoomKey);
                    for (const username of this.mapMaker.firebase.rtcPeers.keys()) {
                        this.mapMaker.firebase.closeRTC(username);
                    }
                    this.mapMaker.firebase.activeRoomKey = null;
                    this.mapMaker.firebase.isHost = false;
                    this.mapMaker.firebase.hostUsername = null;
                    updateRoomControls("ready");
                    logRoom("Room deleted.");
                } catch (error) {
                    logRoom(`Failed to delete room: ${error.message}`, true);
                }
            });
            leaveRoomButton.addEventListener("click", async () => {
                try {
                    const roomKey = this.mapMaker.firebase.activeRoomKey;
                    if (roomKey && this.mapMaker.firebase.username) {
                        await this.mapMaker.firebase.helpers.removeValue(
                            this.mapMaker.firebase.roomDataRef(
                                `players/${encodeURIComponent(this.mapMaker.firebase.username)}`
                            )
                        );
                    }
                    for (const username of this.mapMaker.firebase.rtcPeers.keys()) {
                        this.mapMaker.firebase.closeRTC(username);
                    }
                    this.mapMaker.firebase.activeRoomKey = null;
                    this.mapMaker.firebase.isHost = false;
                    this.mapMaker.firebase.hostUsername = null;
                    updateRoomControls("ready");
                    logRoom("Left room.");
                } catch (error) {
                    logRoom(`Failed to leave room: ${error.message}`, true);
                }
            });

            // we got to sendDiff and onDiff. we can try making a message board.
            const heading3 = document.createElement("h3");
            heading3.textContent = "Messages";
            heading3.style.textAlign = "center";
            roomsFieldset.appendChild(heading3);
            addHr(roomsFieldset);
            const messageBoard = document.createElement("table");
            messageBoard.id = "note-browser-messages";
            // if we're not in a room, hide the message board
            if (!this.mapMaker.firebase.hasConnection()) {
                //messageBoard.classList.add("hide");
            }
            this.updateMessages();
            // send message box
            const sendMessageArea = document.createElement("textarea");
            sendMessageArea.placeholder = "Type a message...";
            sendMessageArea.classList.add("note-title");
            sendMessageArea.id = "note-send-message";
            sendMessageArea.addEventListener("keydown", async event => {
                if (event.key !== "Enter") return;
                event.preventDefault();

                const message = sendMessageArea.value.trim();
                const username = usernameInput.value.trim();
                const roomId = roomsInput.value.trim();

                if (!message || !username || !roomId) return;

                try {
                    await this.mapMaker.firebase.sendDiff({
                        sender: username,
                        message: message,
                        timestamp: Date.now()
                    });
                    sendMessageArea.value = "";
                } catch (error) {
                    console.error("Failed to send message:", error);
                }
            });
            roomsFieldset.appendChild(sendMessageArea);


            uploadDetails.appendChild(roomsFieldset);
            uploadDetails.appendChild(messageBoard);
            noteBrowser.appendChild(uploadDetails);
        }

        function createSettingsSection(){
            const settingsDetails = document.createElement("details");
            if (openCatagories.includes("Settings")) {
                settingsDetails.setAttribute("open", "");
            }
            settingsDetails.id = "Settings";
            const settingsSummary = document.createElement("summary");
            settingsSummary.textContent = "Settings";
            addTooltip(settingsSummary, "Program settings");
            settingsDetails.appendChild(settingsSummary);

            // these buttons used to be in the base mapmaker class - just moving to notes for better organization.
            const heading1 = document.createElement("h3");
            heading1.textContent = "General";
            settingsDetails.appendChild(heading1);
            const buttons = this.mapMaker.loadButtons(settingsDetails);
            buttons.forEach(button => {
                button.classList.add("nav-note");
                button.style.backgroundColor = "#d5c0a3";
                button.style.width = "100%";
            });
            noteBrowser.appendChild(settingsDetails);
        }

        createStandardCatagory.call(this,"Global","global_");
        addHr(noteBrowser);
        createStandardCatagory.call(this,"Character","character_");
        if (!this.mapMaker.uploadMode) {
            addHr(noteBrowser);
            createKeywordsSection.call(this);
            addHr(noteBrowser);
            createTemplatesSection.call(this);
        }

        
        if (Object.keys(this.mapMaker.notes).some(key => /^group_/.test(key))) {
            addHr(noteBrowser);
            getGroupNotesSection.call(this);
        }
        if (!this.mapMaker.uploadMode && Object.keys(this.mapMaker.notes).some(key => /^marker_/.test(key))) {
            addHr(noteBrowser);
            getMarkerNotesSection.call(this);
        }
        if (Object.keys(this.mapMaker.notes).some(key => /^scribble_/.test(key))) {
            addHr(noteBrowser);
            getAnnotatedNotesSection.call(this);
        }
        if (!this.mapMaker.uploadMode) {
            addHr(noteBrowser);
            createUploadSection.call(this);
            addHr(noteBrowser);
            createSettingsSection.call(this);
        }
    }

    updateMessages(){
        const messageBoard = document.getElementById("note-browser-messages");
        if (!messageBoard) return;
        messageBoard.innerHTML = "";
        for (const message of this.messages) {
            const row = document.createElement("tr");
            const senderCell = document.createElement("td");
            senderCell.textContent = message.sender;
            const messageCell = document.createElement("td");
            messageCell.textContent = message.message;
            const timestampCell = document.createElement("td");
            const date = new Date(message.timestamp);
            timestampCell.textContent = date.toLocaleString();
            row.appendChild(senderCell);
            row.appendChild(messageCell);
            row.appendChild(timestampCell);
            messageBoard.appendChild(row);
        }
    }

    async upload(element, id) {
        const txt = element.value.trim();
        element.value = "Uploading...";

        try {
            const notes = { ...this.mapMaker.notes };
            delete notes._upload;
            await this.mapMaker.firebase.uploadNotes(id, notes);

            this.mapMaker.notes["_upload"] = { id };
            element.value = txt;
            this.generateCatagories(...getOpenCatagories());
        } catch (error) {
            element.value = txt;
            console.error(`Failed to upload notes to "${id}".`, error);
            const message = error instanceof Error ? error.message : String(error);
            alert(`Failed to upload notes to "${id}".\n\n${message}`);
        }
    }
    async removeUpload(element, id) {
        // remove the upload id from notes
        const originalText = element.textContent;
        element.textContent = "Removing...";

        try {
            await this.mapMaker.firebase.remove(id);
            delete this.mapMaker.notes["_upload"];
            this.generateCatagories(...getOpenCatagories());
        } catch (error) {
            element.textContent = originalText;
            console.error(`Failed to remove uploaded notes "${id}".`, error);
            const message = error instanceof Error ? error.message : String(error);
            alert(`Failed to remove uploaded notes "${id}".\n\n${message}`);
        }
    }
}

/**
 * Shows the specified elements in the container.
 * @param {*} container 
 * @param {*} selector 
 * @param  {...any} ids 
 */
function showElms(container,cssSelector,...ids){
    const elements = container.querySelectorAll(cssSelector);
    // hide all elements
    elements.forEach(element => {
        element.classList.add('hide');
    });
    // show the specified elements
    ids.forEach(id => {
        if (id === "") return; // skip empty ids
        const element = container.querySelector(`#${id}`);
        if (element) {
            element.classList.remove('hide');
        }
    });
    if (document.body.dataset.uploadMode === "true") {
        ["note-edit", "note-remove", "note-goto"].forEach(id => {
            container.querySelector(`#${id}`)?.classList.add("hide");
        });
    }
}
function getOpenCatagories(){
    const openCatagories = [];
    const details = document.querySelectorAll("#noteBrowser details");
    details.forEach(detail => {
        if (detail.hasAttribute("open")) {
            openCatagories.push(detail.id);
        }
    });
    return openCatagories;
}
/**
 * Creates a color selection slider.
 * @param {HTMLElement} container - Container to append the slider to.
 * @param {(color: string) => void} onChange - Callback fired when the selected color changes.
 * @param {boolean} alpha - Whether to include an alpha gradient.
 * @param {string} initialColor - Initial color used to position the handle.
 * @param {string} width - Optional CSS width.
 * @param {string} height - Optional CSS height.
 * @param {boolean} grayScale - Whether to use a linear white-to-black grayscale gradient.
 * @param {boolean} hexInput - Whether to show the editable hex input.
 * @returns {[HTMLElement, (color?: string, alpha?: boolean, grayScale?: boolean) => void]} Slider wrapper and handle loader.
 */
export function createColorSlider(container, onChange, alpha = false, initialColor = "#ff0000", width, height, grayScale = false, hexInput = false) {
	const wrapper = document.createElement("div");
	wrapper.classList.add("color-slider-wrapper");

	const canvas = document.createElement("canvas");
	canvas.width = 20;
	canvas.height = 20;

	if (width) {
		canvas.style.width = width;
	}

	if (height) {
		canvas.style.height = height;
	}

	canvas.style.cursor = "pointer";
	canvas.style.display = "block";
	canvas.id = `color-slider-canvas+${Math.random().toString(36).substring(2, 15)}`;
	canvas.style.boxSizing = "border-box";
	canvas.classList.add("color-slider");

	const handle = document.createElement("div");
	handle.classList.add("color-slider-handle");

    const colorInput = document.createElement("input");
    colorInput.type = "text";
    colorInput.classList.add("color-slider-input");
    colorInput.inputMode = "text";
    colorInput.maxLength = 9;
    colorInput.spellcheck = false;
    colorInput.setAttribute("aria-label", "Hex color");
    colorInput.hidden = !hexInput;

	const ctx = canvas.getContext("2d");
    const hexColorPattern = /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i;

    function colorToHex(color) {
        const tempCanvas = document.createElement("canvas");
        tempCanvas.width = 1;
        tempCanvas.height = 1;
        const tempCtx = tempCanvas.getContext("2d");
        tempCtx.fillStyle = color;
        tempCtx.fillRect(0, 0, 1, 1);
        const pixel = tempCtx.getImageData(0, 0, 1, 1).data;
        const hex = [...pixel].map(value => value.toString(16).padStart(2, "0"));
        return pixel[3] === 255 ? `#${hex.slice(0, 3).join("")}` : `#${hex.join("")}`;
    }

    function setColorInput(color) {
        colorInput.value = colorToHex(color);
        colorInput.classList.remove("invalid");
    }

	function drawGradient(currentAlpha = alpha, currentGrayScale = grayScale) {
		ctx.clearRect(0, 0, canvas.width, canvas.height);
		ctx.globalCompositeOperation = "source-over";

		if (currentGrayScale) {
			const gradient = ctx.createLinearGradient(0, 0, canvas.width, 0);
			gradient.addColorStop(0, "rgb(255, 255, 255)");
			gradient.addColorStop(1, "rgb(0, 0, 0)");

			ctx.fillStyle = gradient;
			ctx.fillRect(0, 0, canvas.width, canvas.height);

			if (currentAlpha) {
				const alphaGradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
				alphaGradient.addColorStop(0, "rgba(255, 255, 255, 1)");
				alphaGradient.addColorStop(1, "rgba(255, 255, 255, 0)");

				ctx.fillStyle = alphaGradient;
				ctx.globalCompositeOperation = "destination-in";
				ctx.fillRect(0, 0, canvas.width, canvas.height);
				ctx.globalCompositeOperation = "source-over";
			}

			return;
		}

		const centerValue = 0.5;

		if (!currentAlpha) {
			const brightnessGradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
			brightnessGradient.addColorStop(0, "rgba(255, 255, 255, 1)");
			brightnessGradient.addColorStop(centerValue / 2, "rgba(255, 255, 255, 0.3)");
			brightnessGradient.addColorStop(centerValue, "rgba(128, 128, 128, 0)");
			brightnessGradient.addColorStop(1, "rgba(0, 0, 0, 1)");
			brightnessGradient.addColorStop(1 - (1 - centerValue) / 2, "rgba(0, 0, 0, 0.6)");

			ctx.fillStyle = brightnessGradient;
			ctx.fillRect(0, 0, canvas.width, canvas.height);
			ctx.globalCompositeOperation = "color";
		}

		const gradient = ctx.createLinearGradient(0, 0, canvas.width, 0);

		for (let i = 0; i <= 360; i++) {
			gradient.addColorStop(i / 360, `hsl(${i}, 100%, 50%)`);
		}

		ctx.fillStyle = gradient;
		ctx.fillRect(0, 0, canvas.width, canvas.height);

		if (currentAlpha) {
			const alphaGradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
			alphaGradient.addColorStop(0, "rgba(0, 0, 0, 1)");
			alphaGradient.addColorStop(1, "rgba(0, 0, 0, 0)");

			ctx.fillStyle = alphaGradient;
			ctx.globalCompositeOperation = "destination-in";
			ctx.fillRect(0, 0, canvas.width, canvas.height);
		}

		ctx.globalCompositeOperation = "source-over";
	}

	function getPosition(event) {
		const rect = canvas.getBoundingClientRect();
		const scaleX = canvas.width / rect.width;
		const scaleY = canvas.height / rect.height;

		const displayX = Math.max(0, Math.min(event.clientX - rect.left, rect.width));
		const displayY = Math.max(0, Math.min(event.clientY - rect.top, rect.height));

		return {
			x: Math.min(canvas.width - 1, Math.floor(displayX * scaleX)),
			y: Math.min(canvas.height - 1, Math.floor(displayY * scaleY)),
			displayX,
			displayY
		};
	}

	function updateColor(event, currentAlpha = alpha, currentGrayScale = grayScale) {
		const position = getPosition(event);

		if (!currentGrayScale) {
			const hue = position.x / (canvas.width - 1) * 360;
			const snapDistance = 8;
			const snapHues = [0, 60, 120, 180, 240, 300];

			let snappedHue = hue;

			for (const snapHue of snapHues) {
				const distance = Math.abs(hue - snapHue);

				if (distance <= snapDistance) {
					snappedHue = snapHue;
					break;
				}
			}

			if (snappedHue !== hue) {
				position.x = Math.round(snappedHue / 360 * (canvas.width - 1));
				position.displayX = position.x / canvas.width * canvas.getBoundingClientRect().width;
			}
		}

		const imageData = ctx.getImageData(position.x, position.y, 1, 1).data;
		const color = `rgba(${imageData[0]}, ${imageData[1]}, ${imageData[2]}, ${imageData[3] / 255})`;

		handle.style.left = `${position.displayX}px`;
		handle.style.top = `${position.displayY}px`;
		handle.style.background = color;
        setColorInput(color);

		onChange(color);
	}

	drawGradient();

	let isDragging = false;

	canvas.addEventListener("pointerdown", (event) => {
		isDragging = true;
		canvas.setPointerCapture(event.pointerId);
		updateColor(event);
	});

	canvas.addEventListener("pointermove", (event) => {
		if (isDragging) {
			updateColor(event);
		}
	});

	canvas.addEventListener("pointerup", (event) => {
		isDragging = false;
		canvas.releasePointerCapture(event.pointerId);
	});

	canvas.addEventListener("pointercancel", () => {
		isDragging = false;
	});

    colorInput.addEventListener("input", () => {
        const color = colorInput.value.trim();
        const normalizedColor = color.startsWith("#") ? color : `#${color}`;
        const isValid = hexColorPattern.test(normalizedColor);
        colorInput.classList.toggle("invalid", !isValid);
        if (isValid) {
            onChange(normalizedColor);
            loadHandle(normalizedColor, alpha, grayScale, false);
        }
    });

    colorInput.addEventListener("blur", () => {
        const color = colorInput.value.trim();
        const normalizedColor = color.startsWith("#") ? color : `#${color}`;
        colorInput.value = normalizedColor;
        colorInput.classList.toggle("invalid", !hexColorPattern.test(normalizedColor));
    });

    colorInput.addEventListener("keydown", event => {
        if (event.key === "Enter") {
            event.preventDefault();
            colorInput.blur();
        }
    });

    wrapper.append(canvas, handle, colorInput);
    // if container is null, append to body
    if (!container) {
        document.body.appendChild(wrapper);
    } else {
        container.appendChild(wrapper);
    }
    setColorInput(initialColor);

	/**
	 * Gets the Y-axis curve for positioning the handle.
	 * @param {boolean} currentAlpha - Whether alpha mode is enabled.
	 * @param {boolean} currentGrayScale - Whether grayscale mode is enabled.
	 * @returns {{x: number[][], y: number[][]}} Gradient curves.
	 */
	function getGradientCurves(currentAlpha, currentGrayScale) {
		if (currentGrayScale) {
			return {
				x: [[0, 1], [1, 0]],
				y: currentAlpha ? [[0, 1], [1, 0]] : [[0, 1]]
			};
		}

		const centerValue = 0.5;

		return {
			x: [[0, 0], [1, 360]],
			y: currentAlpha
				? [[0, 1], [1, 0]]
				: [
					[0, 1],
					[centerValue / 2, 0.65],
					[centerValue, 0.5],
					[1 - (1 - centerValue) / 2, 0.2],
					[1, 0]
				]
		};
	}

	/**
	 * Positions the handle using a color and slider mode.
	 * @param {string} color - Color to position the handle for.
	 * @param {boolean} currentAlpha - Whether alpha mode is enabled.
	 * @param {boolean} currentGrayScale - Whether grayscale mode is enabled.
	 */
    function loadHandle(color = initialColor, currentAlpha = alpha, currentGrayScale = grayScale, updateInput = true) {
        if (updateInput) {
            setColorInput(color);
        }
		requestAnimationFrame(() => {
			drawGradient(currentAlpha, currentGrayScale);

			const rect = canvas.getBoundingClientRect();
			const curves = getGradientCurves(currentAlpha, currentGrayScale);

			const tempCanvas = document.createElement("canvas");
			tempCanvas.width = 1;
			tempCanvas.height = 1;

			const tempCtx = tempCanvas.getContext("2d");
			tempCtx.fillStyle = color;
			tempCtx.fillRect(0, 0, 1, 1);

			const pixel = tempCtx.getImageData(0, 0, 1, 1).data;
			const hsla = rgbaToHsla(pixel[0], pixel[1], pixel[2], pixel[3] / 255);

			let x;

			if (currentGrayScale) {
				const brightness = (pixel[0] + pixel[1] + pixel[2]) / (255 * 3);
				x = (1 - brightness) * rect.width;
			} else {
				x = hsla[0] / 360 * rect.width;
			}

			const lightness = currentAlpha ? hsla[3] : hsla[2];

			let normalizedY = 0;

			if (curves.y.length > 1) {
				for (let i = 0; i < curves.y.length - 1; i++) {
					const [y1, value1] = curves.y[i];
					const [y2, value2] = curves.y[i + 1];

					const minValue = Math.min(value1, value2);
					const maxValue = Math.max(value1, value2);

					if (lightness < minValue || lightness > maxValue) {
						continue;
					}

					const t = (lightness - value1) / (value2 - value1);
					normalizedY = y1 + t * (y2 - y1);
					break;
				}
			}

			handle.style.left = `${x}px`;
			handle.style.top = `${normalizedY * rect.height}px`;
			handle.style.background = color;
		});
	}

	return [wrapper, loadHandle];
}
function rgbaToHsla(r, g, b, a) {
    r /= 255;
    g /= 255;
    b /= 255;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h, s, l = (max + min) / 2;

    if (max === min) {
        h = s = 0; // achromatic
    } else {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

        switch (max) {
            case r:
                h = (g - b) / d + (g < b ? 6 : 0);
                break;
            case g:
                h = (b - r) / d + 2;
                break;
            case b:
                h = (r - g) / d + 4;
                break;
        }

        h /= 6;
    }

    return [h * 360, s, l, a];
}
function getRGB(string){
    // convert hex, rgb, rgba, hsl, hsla to rgb
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.fillStyle = string;
    const computedColor = ctx.fillStyle;

    if (computedColor.startsWith("rgb")) {
        const rgbValues = computedColor.match(/\d+/g).map(Number);
        return rgbValues.slice(0, 3); // Return only the RGB values, ignore alpha if present
    }
    if (computedColor.startsWith("hsl")) {
        const hslValues = computedColor.match(/\d+/g).map(Number);
        const [h, s, l] = hslValues;
        const rgb = hslToRgb(h, s, l);
        return rgb;
    }
    if (computedColor.startsWith("hsla")) {
        const hslaValues = computedColor.match(/\d+/g).map(Number);
        const [h, s, l, a] = hslaValues;
        const rgb = hslToRgb(h, s, l);
        return rgb;
    }
    if (computedColor.startsWith("#")) {
        const hex = computedColor.slice(1);
        let r, g, b;
        
        if (hex.length === 3) {
            r = parseInt(hex[0] + hex[0], 16);
            g = parseInt(hex[1] + hex[1], 16);
            b = parseInt(hex[2] + hex[2], 16);
        }
        else if (hex.length === 6) {
            r = parseInt(hex.slice(0, 2), 16);
            g = parseInt(hex.slice(2, 4), 16);
            b = parseInt(hex.slice(4, 6), 16);
        }
        else if (hex.length === 8) {
            r = parseInt(hex.slice(0, 2), 16);
            g = parseInt(hex.slice(2, 4), 16);
            b = parseInt(hex.slice(4, 6), 16);
            // const a = parseInt(hex.slice(6, 8), 16) / 255; // Alpha value (0-1)
        }
        else {
            return null; // Invalid hex format
        }
        return [r, g, b];
    }
    return null; // Return null if the color format is not recognized
}