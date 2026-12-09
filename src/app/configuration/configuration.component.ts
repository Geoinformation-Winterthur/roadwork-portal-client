/**
 * @author Edgar Butwilowski
 * @copyright Copyright (c) Fachstelle Geoinformation Winterthur. All rights reserved.
 *
 * ConfigurationComponent
 * ----------------------
 * Component for viewing and updating application-wide configuration dates.
 * Values are edited via Angular FormControls and persisted through AppConfigService.
 *
 * Notes:
 * - Date fields are drafts and require an explicit save action.
 * - Existing KAP/OKS dates cannot be rescheduled by the append-only API.
 */
import { Component, OnInit } from '@angular/core';
import { FormControl } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ErrorMessageEvaluation } from 'src/helper/error-message-evaluation';
import { ConfigurationData } from 'src/model/configuration-data';
import { AppConfigService } from 'src/services/app-config.service';

@Component({
  selector: 'app-configuration',
  templateUrl: './configuration.component.html',
  styleUrls: ['./configuration.component.css']
})
export class ConfigurationComponent implements OnInit {

  /** Backing model for configuration; populated on init and after successful updates. */
  configurationData: ConfigurationData = new ConfigurationData();

  /** Form controls for SKS planned dates (up to 6 entries). */
  dateSks1Control: FormControl = new FormControl();
  dateSks2Control: FormControl = new FormControl();
  dateSks3Control: FormControl = new FormControl();
  dateSks4Control: FormControl = new FormControl();
  dateSks5Control: FormControl = new FormControl();
  dateSks6Control: FormControl = new FormControl();

  /** Form controls for KAP planned dates (up to 4 entries). */
  dateKap1Control: FormControl = new FormControl();
  dateKap2Control: FormControl = new FormControl();
  dateKap3Control: FormControl = new FormControl();
  dateKap4Control: FormControl = new FormControl();

  /** Form controls for OKS planned dates (up to 11 entries). */
  dateOks1Control: FormControl = new FormControl();
  dateOks2Control: FormControl = new FormControl();
  dateOks3Control: FormControl = new FormControl();
  dateOks4Control: FormControl = new FormControl();
  dateOks5Control: FormControl = new FormControl();
  dateOks6Control: FormControl = new FormControl();
  dateOks7Control: FormControl = new FormControl();
  dateOks8Control: FormControl = new FormControl();
  dateOks9Control: FormControl = new FormControl();
  dateOks10Control: FormControl = new FormControl();
  dateOks11Control: FormControl = new FormControl();

  datesSaving = false;
  datesLoaded = false;
  datesChanged = false;

  private savedKapDates: (Date | null)[] = [];
  private savedOksDates: (Date | null)[] = [];

  private get kapControls(): FormControl[] {
    return [this.dateKap1Control, this.dateKap2Control, this.dateKap3Control, this.dateKap4Control];
  }

  private get oksControls(): FormControl[] {
    return [this.dateOks1Control, this.dateOks2Control, this.dateOks3Control,
      this.dateOks4Control, this.dateOks5Control, this.dateOks6Control,
      this.dateOks7Control, this.dateOks8Control, this.dateOks9Control,
      this.dateOks10Control, this.dateOks11Control];
  }

  private appConfigService: AppConfigService;
  private snackBar: MatSnackBar;

  constructor(appConfigService: AppConfigService,
      snackBar: MatSnackBar) {
    this.appConfigService = appConfigService;
    this.snackBar = snackBar;
  }

  /**
   * Loads the current configuration from the backend.
   * Displays a snackbar if the backend returns a coded/explicit error message.
   */
  ngOnInit(): void {
    this.appConfigService.getConfigurationData()
    .subscribe({
      next: (configData) => {
        if (configData) {
          // Normalize potential coded error messages such as "SSP-<n>".
          ErrorMessageEvaluation._evaluateErrorMessage(configData);
          if (configData.errorMessage !== "") {
            this.snackBar.open(configData.errorMessage, "", {
              duration: 4000
            });
          } else {
            // Bind the fetched configuration to the view model.
            this.configurationData = configData;
            this.setSavedDates(configData);
          }
        }
      },
      error: (error) => {
        // Intentionally silent; could surface a generic error if desired.
      }
    });
  }

  /**
   * Saves general configuration values without persisting date drafts.
   */
  update() {
    if (this.configurationData) {
      const configToSave = this.configurationPayload(false);
      this.appConfigService.updateConfigurationData(configToSave)
        .subscribe({
          next: (configData) => {
            // Expand possible code-based error messages before display.
            ErrorMessageEvaluation._evaluateErrorMessage(configData);
            if (configData.errorMessage !== "") {
              this.snackBar.open(configData.errorMessage, "", {
                duration: 4000
              });
            } else {
              // Replace local model with the saved version from the backend.
              this.configurationData.minAreaSize = configData.minAreaSize;
              this.configurationData.maxAreaSize = configData.maxAreaSize;
            }
          },
          error: (error) => {
            this.snackBar.open('Konfiguration konnte nicht gespeichert werden.', '', { duration: 6000 });
          }
        });
    }
  }

  private copyDates(dates: Date[] | null | undefined, limit: number): (Date | null)[] {
    const result: (Date | null)[] = [];
    for (let i = 0; i < limit; i++) {
      const date = dates && dates[i] ? new Date(dates[i]) : null;
      result.push(date && !isNaN(date.getTime()) ? date : null);
    }
    return result;
  }

  private setSavedDates(configData: ConfigurationData): void {
    this.savedKapDates = this.copyDates(configData.plannedDatesKap, this.kapControls.length);
    this.savedOksDates = this.copyDates(configData.plannedDatesOks, this.oksControls.length);
    this.restoreDateControls();
    this.datesLoaded = true;
  }

  private restoreDateControls(): void {
    this.kapControls.forEach((control, index) => control.setValue(this.savedKapDates[index], { emitEvent: false }));
    this.oksControls.forEach((control, index) => control.setValue(this.savedOksDates[index], { emitEvent: false }));
    this.datesChanged = false;
  }

  private dateKey(value: any): string {
    if (!value) return '';
    const date = new Date(value);
    if (isNaN(date.getTime())) return 'INVALID';
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
  }

  onDateChanged(): void {
    this.datesChanged = this.kapControls.some((control, index) =>
      this.dateKey(control.value) !== this.dateKey(this.savedKapDates[index])) ||
      this.oksControls.some((control, index) =>
        this.dateKey(control.value) !== this.dateKey(this.savedOksDates[index]));
  }

  discardDateChanges(): void {
    if (!this.datesSaving) this.restoreDateControls();
  }

  private configurationPayload(includeDates: boolean): ConfigurationData {
    const payload: ConfigurationData = { ...this.configurationData };
    payload.plannedDatesSks = null;
    payload.plannedDatesKms = null;
    // Preserve any loaded dates beyond the number of visible calendar fields.
    payload.plannedDatesKap = includeDates
      ? [...this.kapControls.filter(c => !!c.value).map(c => new Date(c.value)),
         ...(this.configurationData.plannedDatesKap || []).slice(this.kapControls.length)]
      : null as any;
    payload.plannedDatesOks = includeDates
      ? [...this.oksControls.filter(c => !!c.value).map(c => new Date(c.value)),
         ...(this.configurationData.plannedDatesOks || []).slice(this.oksControls.length)]
      : null as any;
    return payload;
  }

  saveDateChanges(): void {
    if (!this.datesLoaded || !this.datesChanged || this.datesSaving) return;
    const controls = [...this.kapControls, ...this.oksControls];
    if (controls.some(control => control.invalid || this.dateKey(control.value) === 'INVALID')) {
      this.snackBar.open('Bitte gültige Termine eingeben.', '', { duration: 6000 });
      return;
    }
    // Prevent an old date being silently retained while a replacement is inserted.
    const existingDateChanged = this.kapControls.some((control, index) =>
      this.savedKapDates[index] !== null &&
      this.dateKey(control.value) !== this.dateKey(this.savedKapDates[index])) ||
      this.oksControls.some((control, index) =>
        this.savedOksDates[index] !== null &&
        this.dateKey(control.value) !== this.dateKey(this.savedOksDates[index]));
    if (existingDateChanged) {
      this.snackBar.open('Bestehende KAP/OKS-Termine können hier nicht verschoben oder gelöscht werden. Änderungen verwerfen oder neue Termine in leeren Feldern ergänzen.', 'OK', { duration: 10000 });
      return;
    }
    const payload = this.configurationPayload(true);
    this.datesSaving = true;
    this.appConfigService.updateConfigurationData(payload).subscribe({
      next: (response) => {
        this.datesSaving = false;
        ErrorMessageEvaluation._evaluateErrorMessage(response);
        if (response.errorMessage) {
          this.snackBar.open(response.errorMessage, '', { duration: 7000 });
          return;
        }
        // Reload the persisted dates instead of trusting the submitted draft.
        this.appConfigService.getConfigurationData().subscribe({
          next: (saved) => {
            if (saved && !saved.errorMessage) {
              this.configurationData = saved;
              this.setSavedDates(saved);
              this.snackBar.open('Termine gespeichert.', '', { duration: 4000 });
            } else {
              this.snackBar.open('Bitte Termine neu laden und prüfen.', '', { duration: 7000 });
            }
          },
          error: () => this.snackBar.open('Bitte Termine neu laden und prüfen.', '', { duration: 7000 })
        });
      },
      error: (error) => {
        this.datesSaving = false;
        const message = error?.error?.detail || 'Termine konnten nicht gespeichert werden. Bestehende Termine dürfen nicht ersetzt werden.';
        this.snackBar.open(message, 'OK', { duration: 10000 });
      }
    });
  }
}
