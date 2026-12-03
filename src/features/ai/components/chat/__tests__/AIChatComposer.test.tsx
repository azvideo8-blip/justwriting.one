import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { AIChatComposer, type AIChatComposerProps } from '../AIChatComposer';
import { renderWithProviders } from '../../../../../test/utils/render';

const defaultProps: AIChatComposerProps = {
  isMobile: false,
      inputText: 'Hello',
  setInputText: vi.fn(),
  inputRef: { current: null },
  isLoading: false,
  onStop: vi.fn(),
  onSend: vi.fn(),
  pendingAttachments: [],
  removePendingAttachment: vi.fn(),
  onPasteAsNote: vi.fn(),
  attachMenuOpen: false,
  setAttachMenuOpen: vi.fn(),
  attachMenuRef: { current: null },
  fileInputRef: { current: null },
  onFileUpload: vi.fn(),
  onOpenDocPicker: vi.fn(),
  dailyLimitRemaining: 10,
  dailyLimitTotal: 30,
  reasoningRemaining: 5,
  reasoningLimit: 5,
  reasoning: false,
  maxInputChars: 1000,
  crisisActive: false,
  dismissCrisis: vi.fn(),
};

// A9 (FN-2б): под одной приложенной заметкой — подсказка приложить и ту, о которой речь;
// без вложений и при двух — нет. Мутация «показывать при любом числе» → красный.
describe('AIChatComposer attach-more hint', () => {
  const att = (title: string) => ({ title });
  it('одна приложенная — подсказка видна', () => {
    renderWithProviders(<AIChatComposer {...defaultProps} pendingAttachments={[att('Сессия')]} />);
    expect(screen.getByTestId('ai-attach-more-hint')).toHaveTextContent(/приложить ещё заметку|attach another note/i);
  });
  it('без вложений и при двух — подсказки нет', () => {
    const { unmount } = renderWithProviders(<AIChatComposer {...defaultProps} />);
    expect(screen.queryByTestId('ai-attach-more-hint')).toBeNull();
    unmount();
    renderWithProviders(<AIChatComposer {...defaultProps} pendingAttachments={[att('А'), att('Б')]} />);
    expect(screen.queryByTestId('ai-attach-more-hint')).toBeNull();
  });
});

// Случай #31: приложенная неразобранная — строка от приложения про точность поиска.
// Мутация: убрать блок attachedUnanalysed → красный.
describe('AIChatComposer unanalysed-note hint', () => {
  it('видна только при неразобранной приложенной', () => {
    const { unmount } = renderWithProviders(<AIChatComposer {...defaultProps} pendingAttachments={[{ title: 'Аудио' }]} attachedUnanalysed />);
    expect(screen.getByTestId('ai-attach-unanalysed-hint')).toHaveTextContent(/не разобрана|isn’t analysed/i);
    unmount();
    renderWithProviders(<AIChatComposer {...defaultProps} pendingAttachments={[{ title: 'Аудио' }]} attachedUnanalysed={false} />);
    expect(screen.queryByTestId('ai-attach-unanalysed-hint')).toBeNull();
  });
});

describe('AIChatComposer quota indicator', () => {
  it('disables send button and displays reset text when dailyLimitRemaining is 0', () => {
    renderWithProviders(
      <AIChatComposer
        {...defaultProps}
        dailyLimitRemaining={0}
      />
    );

    const sendButton = screen.getByRole('button', { name: /отправить|send/i });
    expect(sendButton).toBeDisabled();

    expect(screen.getByText(/сброс через \d+ ч|resets in \d+ h/i)).toBeInTheDocument();
  });

  it('keeps reasoning sends available when only the chat quota is spent', () => {
    // Server keeps chat and reasoning in separate buckets (postgresAiContext.ts).
    renderWithProviders(
      <AIChatComposer
        {...defaultProps}
        dailyLimitRemaining={0}
        reasoning={true}
        reasoningRemaining={3}
      />
    );

    expect(screen.getByRole('button', { name: /отправить|send/i })).not.toBeDisabled();
    // The input itself must stay enabled too: the send-button gate was fixed in
    // review, the textarea was not, so a reasoning user with chat spent could not
    // type. getByRole('textbox') is the composer's only textarea.
    expect(screen.getByRole('textbox')).not.toBeDisabled();
  });

  it('disables the input as well as send when the active mode\'s quota is spent (reasoning=0)', () => {
    renderWithProviders(
      <AIChatComposer
        {...defaultProps}
        dailyLimitRemaining={10}
        reasoning={true}
        reasoningRemaining={0}
      />
    );
    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(screen.getByRole('button', { name: /отправить|send/i })).toBeDisabled();
  });

  it('applies warning class when dailyLimitRemaining is 2', () => {
    const { container } = renderWithProviders(
      <AIChatComposer
        {...defaultProps}
        dailyLimitRemaining={2}
      />
    );

    const warningElement = container.querySelector('.text-accent-warning');
    expect(warningElement).toBeInTheDocument();
    expect(warningElement?.textContent).toContain('2/30');

    const warningBar = container.querySelector('.bg-accent-warning');
    expect(warningBar).toBeInTheDocument();
  });
});

describe('AIChatComposer — приложенная заметка без вопроса', () => {
  const noteProps = {
    ...defaultProps,
    isMobile: false,
      inputText: '',
    pendingAttachments: [{ title: 'Аскеза 6', lastSessionAt: new Date(2026, 8, 29, 12).getTime() }],
    onAnalyzeNote: vi.fn(),
    onRelateNote: vi.fn(),
  };

  it('спрашивает, что сделать, с названием и датой заметки, и зовёт выбранное', () => {
    renderWithProviders(<AIChatComposer {...noteProps} />);
    expect(screen.getByRole('group').getAttribute('aria-label')).toMatch(/Аскеза 6.*29 (сентября|September)/);
    screen.getByRole('button', { name: /Обсудить заметку|Discuss this note/ }).click();
    expect(noteProps.onAnalyzeNote).toHaveBeenCalledTimes(1);
    screen.getByRole('button', { name: /Связать|Relate/ }).click();
    expect(noteProps.onRelateNote).toHaveBeenCalledTimes(1);
  });

  it('с вопросом в поле — не спрашивает', () => {
    renderWithProviders(<AIChatComposer {...noteProps} inputText="почему так?" />);
    expect(screen.queryByRole('button', { name: /Обсудить заметку|Discuss this note/ })).toBeNull();
  });

  it('после строгого ответа предлагает посмотреть в других записях', () => {
    const onLookWider = vi.fn();
    renderWithProviders(<AIChatComposer {...defaultProps} onLookWider={onLookWider} />);
    screen.getByRole('button', { name: /Посмотреть в других записях|Look in other entries/ }).click();
    expect(onLookWider).toHaveBeenCalledTimes(1);
  });
});

// UX-3: Enter на телефоне — перенос строки, на компьютере — отправка; Shift+Enter не отправляет нигде.
// Мутация: убрать `!isMobile &&` из onKeyDown → первый тест красный.
describe('AIChatComposer Enter (UX-3)', () => {
  const pressEnter = (shiftKey = false) => {
    const box = screen.getByRole('textbox');
    // fireEvent возвращает false, когда обработчик сделал preventDefault.
    return fireEvent.keyDown(box, { key: 'Enter', shiftKey });
  };
  it('телефон: Enter не отправляет и не гасит перенос', () => {
    const onSend = vi.fn();
    renderWithProviders(<AIChatComposer {...defaultProps} isMobile onSend={onSend} />);
    expect(pressEnter()).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
  });
  it('компьютер: Enter отправляет, Shift+Enter — нет', () => {
    const onSend = vi.fn();
    renderWithProviders(<AIChatComposer {...defaultProps} onSend={onSend} />);
    expect(pressEnter(true)).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
    expect(pressEnter()).toBe(false);
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});

// UX-4: поле живёт, пока собеседник отвечает; пауза — на кнопке, а не ошибкой.
// Мутации: вернуть `isLoading ||` в disabled поля → первый красный; убрать
// `|| cooldownLeft > 0` из disabled кнопки → третий красный.
describe('AIChatComposer: поле и пауза (UX-4)', () => {
  it('во время ответа поле не выключено, вместо «Отправить» — «Стоп»', () => {
    renderWithProviders(<AIChatComposer {...defaultProps} isLoading />);
    expect(screen.getByRole('textbox')).not.toBeDisabled();
    expect(screen.queryByRole('button', { name: /^Отправить$|^Send$/ })).toBeNull();
  });
  it('без квоты поле выключено', () => {
    renderWithProviders(<AIChatComposer {...defaultProps} dailyLimitRemaining={0} />);
    expect(screen.getByRole('textbox')).toBeDisabled();
  });
  it('в паузе кнопка отправки выключена и считает секунды', () => {
    renderWithProviders(<AIChatComposer {...defaultProps} cooldownLeft={7} />);
    const btn = screen.getByTestId('ai-send-cooldown').closest('button')!;
    expect(btn).toBeDisabled();
    expect(btn).toHaveTextContent(/7\s*(с|s)/);
    expect(btn).toHaveAccessibleName(/7/);
  });
});

// UX-1: под неразобранной приложенной — кнопка «Разобрать сейчас»; идёт разбор — она занята;
// чип «Разобрать» (строгий ход) назван «Обсудить заметку».
// Мутации: убрать блок кнопки → первый красный; убрать disabled={analysingAttached} → второй красный.
describe('AIChatComposer: «Разобрать сейчас» (UX-1)', () => {
  const att = [{ title: 'Аудио' }];
  it('кнопка зовёт обработчик', () => {
    const onAnalyzeAttached = vi.fn();
    renderWithProviders(<AIChatComposer {...defaultProps} pendingAttachments={att} attachedUnanalysed onAnalyzeAttached={onAnalyzeAttached} />);
    fireEvent.click(screen.getByTestId('ai-analyze-now'));
    expect(onAnalyzeAttached).toHaveBeenCalledTimes(1);
  });
  it('пока идёт разбор — кнопка занята', () => {
    const onAnalyzeAttached = vi.fn();
    renderWithProviders(<AIChatComposer {...defaultProps} pendingAttachments={att} attachedUnanalysed analysingAttached onAnalyzeAttached={onAnalyzeAttached} />);
    const btn = screen.getByTestId('ai-analyze-now');
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(onAnalyzeAttached).not.toHaveBeenCalled();
  });
  it('без обработчика подсказка остаётся строкой', () => {
    renderWithProviders(<AIChatComposer {...defaultProps} pendingAttachments={att} attachedUnanalysed />);
    expect(screen.queryByTestId('ai-analyze-now')).toBeNull();
  });
  it('чип строгого хода — «Обсудить заметку»', () => {
    renderWithProviders(<AIChatComposer {...defaultProps} inputText="" pendingAttachments={att} onAnalyzeNote={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Обсудить заметку|Discuss this note/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Разобрать$|^Analyze$/ })).toBeNull();
  });
});

// UX-7: чип версий — постоянный, пока идёт не ответ и нет кризиса.
// Мутации: убрать `!crisisActive` у чипа → кризисный тест красный; убрать `!isLoading` → тест ответа красный.
describe('AIChatComposer: чип версий (UX-7)', () => {
  it('чип зовёт обработчик', () => {
    const onAskHypotheses = vi.fn();
    renderWithProviders(<AIChatComposer {...defaultProps} onAskHypotheses={onAskHypotheses} />);
    fireEvent.click(screen.getByTestId('ai-ask-hypotheses'));
    expect(onAskHypotheses).toHaveBeenCalledTimes(1);
  });
  it('без обработчика чипа нет', () => {
    renderWithProviders(<AIChatComposer {...defaultProps} />);
    expect(screen.queryByTestId('ai-ask-hypotheses')).toBeNull();
  });
  it('пока идёт ответ и в кризисном ходе чипа нет', () => {
    const { unmount } = renderWithProviders(<AIChatComposer {...defaultProps} isLoading onAskHypotheses={vi.fn()} />);
    expect(screen.queryByTestId('ai-ask-hypotheses')).toBeNull();
    unmount();
    renderWithProviders(<AIChatComposer {...defaultProps} crisisActive onAskHypotheses={vi.fn()} />);
    expect(screen.queryByTestId('ai-ask-hypotheses')).toBeNull();
  });
});

// Владелец 03.12: вопрос, углубляющий ответ, — полупрозрачной подсказкой в пустой строке;
// Tab вставляет. Мутации: убрать ветку Tab → красный «Tab вставляет»; показывать
// подсказку поверх набранного → красный «набранное не трогает».
describe('AIChatComposer ghost suggestion', () => {
  const Q = 'А что изменилось бы, если сказать ей прямо?';
  it('пустая строка: подсказка — плейсхолдер, Tab вставляет', () => {
    const setInputText = vi.fn();
    renderWithProviders(<AIChatComposer {...defaultProps} inputText="" setInputText={setInputText} ghostSuggestion={Q} />);
    const input = screen.getByTestId('ai-composer-input');
    expect(input.getAttribute('placeholder')).toBe(Q);
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(setInputText).toHaveBeenCalledWith(Q);
  });
  it('набранное не трогает: ни плейсхолдера, ни вставки по Tab', () => {
    const setInputText = vi.fn();
    renderWithProviders(<AIChatComposer {...defaultProps} inputText="своё" setInputText={setInputText} ghostSuggestion={Q} />);
    fireEvent.keyDown(screen.getByTestId('ai-composer-input'), { key: 'Tab' });
    expect(setInputText).not.toHaveBeenCalled();
  });
  it('телефон: кнопка «вставить» вместо Tab', () => {
    const setInputText = vi.fn();
    renderWithProviders(<AIChatComposer {...defaultProps} isMobile inputText="" setInputText={setInputText} ghostSuggestion={Q} />);
    fireEvent.click(screen.getByTestId('ai-ghost-accept'));
    expect(setInputText).toHaveBeenCalledWith(Q);
  });
});
