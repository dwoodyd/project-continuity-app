import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { groupTaskPresentation, normalizeTaskTitle, shortTaskGroups } from '../client/src/lib/taskPresentation';
import { TodayTaskList } from '../client/src/components/TodayTaskList';
import { ResumePointCards } from '../client/src/components/ResumePointCards';
const task = (id: string, title: string, extra = {}) => ({ id, title, done: false, ...extra });

describe('calm Today task presentation', () => {
  it('collapses formatting variants while retaining every original ID and record', () => {
    const tasks = [task('one', 'Write the outline.'), task('two', '  WRITE  the outline! '), task('three', 'Write the intro')];
    const before = JSON.stringify(tasks);
    const groups = groupTaskPresentation(tasks);
    expect(groups[0].clusters).toHaveLength(2);
    expect(groups[0].clusters[0].tasks.map(t => t.id)).toEqual(['one', 'two']);
    expect(JSON.stringify(tasks)).toBe(before);
  });
  it('does not collapse different numbers, dates, verbs, status or project/thread identity', () => {
    const tasks = [task('1', 'Call on Dec 5'), task('2', 'Call on Dec 6'), task('3', 'Call on Dec 5', { projectId: 8 }), task('4', 'Call on Dec 5', { done:true }), task('5', 'Call on Dec 5', { threadSlug:'a' }), task('6', 'Call on Dec 5', { threadSlug:'b' }), task('7', 'Cancel on Dec 5')];
    expect(groupTaskPresentation(tasks).reduce((n,g) => n + g.clusters.length,0)).toBe(7);
    expect(normalizeTaskTitle('Invoice 1')).not.toBe(normalizeTaskTitle('Invoice 2'));
  });
  it('groups by project and explicit thread with an honest unassigned fallback', () => {
    const groups = groupTaskPresentation([task('1','One',{projectId:2}),task('2','Two',{projectId:2}),task('3','Three'),task('4','Four',{threadSlug:'book',threadTitle:'The book'})], [{id:2,title:'Continuary'}]);
    expect(groups.map(g => g.label)).toEqual(['Continuary','Your tasks','The book']);
    expect(groups[0].clusters).toHaveLength(2);
  });
  it('limits the default presentation to five rows globally, not five per group', () => {
    const tasks = Array.from({length:58},(_,i) => task(String(i),`Task ${i}`,{projectId:i%3}));
    const groups = groupTaskPresentation(tasks);
    expect(shortTaskGroups(groups).reduce((n,g) => n+g.clusters.length,0)).toBe(5);
    expect(groups.reduce((n,g) => n+g.clusters.length,0)).toBe(58);
  });
  it('renders a five-row default, truthful open count and Show all control', () => {
    const tasks = Array.from({length:58},(_,i) => task(String(i),`Task ${i}`));
    const html = renderToStaticMarkup(createElement(TodayTaskList, {tasks, renderTask: t=>createElement('span',null,t.title)}));
    expect(html.match(/data-task-row=/g)).toHaveLength(5);
    expect(html).toContain('Show all (58)');
    expect(html).toContain('58 open tasks');
  });
  it('keeps a just-added task visible in the short view without rewriting stored order', () => {
    const tasks = Array.from({length:8},(_,i) => task(String(i),`Task ${i}`));
    const before = JSON.stringify(tasks);
    const html = renderToStaticMarkup(createElement(TodayTaskList, {tasks, highlightTaskId:'7', renderTask:t=>createElement('span',null,t.title)}));
    expect(html.match(/data-task-row=/g)).toHaveLength(5);
    expect(html).toContain('Task 7');
    expect(JSON.stringify(tasks)).toBe(before);
  });
  it('counts duplicate copies separately from distinct rows and carryover', () => {
    const html = renderToStaticMarkup(createElement(TodayTaskList, {tasks:[task('a','Outline',{carryoverCount:7}),task('b','Outline.')],renderTask:t=>createElement('span',null,t.title)}));
    expect(html.match(/data-task-row=/g)).toHaveLength(1);
    expect(html).toContain('2 copies');
    expect(html).toContain('2 open tasks in 1 distinct row');
    expect(html).not.toContain('7 copies');
  });
  it('keeps completed tasks reachable even when all tasks are done', () => {
    const html = renderToStaticMarkup(createElement(TodayTaskList, {tasks:[task('a','Done',{done:true})],renderTask:t=>createElement('span',null,t.title)}));
    expect(html).toContain('Completed (1)');
    expect(html).toContain('Your completed tasks are kept below');
  });
  it('keeps Resume Point editing reachable even without threads', () => {
    const html = renderToStaticMarkup(createElement(ResumePointCards, {context:{nearestHardDate:null,choices:[]},onMoveToCapture:()=>{}}));
    expect(html).toContain('Edit / All threads');
    expect(html).toContain('href="/resume-point"');
  });
  it('shows one Resume Point choice by default without hiding its controls', () => {
    const html = renderToStaticMarkup(createElement(ResumePointCards, {context:{nearestHardDate:null,choices:[{category:'work',title:'One',nextAction:'Outline'},{category:'home',title:'Two',nextAction:'Call'}]},onMoveToCapture:()=>{}}));
    expect(html).toContain('Outline');
    expect(html).not.toContain('>Call<');
    expect(html).toContain('More threads (1)');
    expect(html).toContain('Edit / All threads');
  });
});
